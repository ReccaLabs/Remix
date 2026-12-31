import { ApiError, type ErrorCode, type MyLesson } from '@remix/types/api';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const call = vi.hoisted(() => vi.fn());
vi.mock('./api', () => ({
  getApi: async () => ({ call }),
  problemCode: (err: unknown) => (err instanceof ApiError ? err.problem.code : null),
}));
vi.mock('./request', () => ({ getRequestContext: async () => ({ requestId: 'req-1' }) }));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('404');
  },
  redirect: (to: string) => {
    throw new Error(`to ${to}`);
  },
}));
const { loadClassLessons, loadContinueWatching, loadLesson, loadSiblings } = await import('./learn');

const L = (n: number) => `0193f1c2-7b1d-7c3e-9a4f-${String(n).padStart(12, '0')}`;
const C1 = L(100);
const refuse = (status: number, code: ErrorCode) =>
  call.mockRejectedValue(
    new ApiError({ type: 'about:blank', title: 'Secret title', status, code } as never),
  );
const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
beforeEach(() => {
  call.mockReset();
  log.mockClear();
});

describe('loadClassLessons', () => {
  it('asks for one month', async () => {
    call.mockResolvedValue({ items: [] });
    await loadClassLessons(C1, '2026-10-01');
    expect(call).toHaveBeenCalledExactlyOnceWith('myClassLessons', {
      params: { id: C1 },
      query: { month: '2026-10-01' },
    });
  });
  it('a wrong month goes to the class, a wrong class or address is a 404, no session is the login', async () => {
    refuse(404, 'NOT_FOUND');
    await expect(loadClassLessons(C1, '2020-01-01')).rejects.toThrow(`to /app/classes/${C1}`);
    await expect(loadClassLessons(C1, undefined)).rejects.toThrow('404');
    refuse(401, 'UNAUTHENTICATED');
    await expect(loadClassLessons(C1, undefined)).rejects.toThrow('to /login');
  });
  it('anything else is an error on the page; the log has a code and no content', async () => {
    call.mockRejectedValue(new TypeError('fetch failed'));
    expect(await loadClassLessons(C1, undefined)).toBeNull();
    expect(log.mock.calls[0]?.[1]).toEqual({ code: 'NO_PROBLEM_RESPONSE', requestId: 'req-1' });
    refuse(500, 'INTERNAL');
    expect(await loadClassLessons(C1, undefined)).toBeNull();
    expect(JSON.stringify(log.mock.calls)).not.toContain('Secret title');
  });
});

it('an address that is not an id is a 404 without asking the API', async () => {
  await expect(loadClassLessons('nonsense', undefined)).rejects.toThrow('404');
  await expect(loadLesson('../admin')).rejects.toThrow('404');
  expect(call).not.toHaveBeenCalled();
});

describe('loadLesson', () => {
  it('separates open, locked, missing and failed', async () => {
    call.mockResolvedValue({ id: L(1) });
    expect(await loadLesson(L(1))).toEqual({ kind: 'open', lesson: { id: L(1) } });
    refuse(403, 'PAYMENT_REQUIRED');
    expect(await loadLesson(L(2))).toEqual({ kind: 'locked' });
    expect(log).not.toHaveBeenCalled();
    refuse(404, 'NOT_FOUND');
    await expect(loadLesson(L(3))).rejects.toThrow('404');
    refuse(500, 'INTERNAL');
    expect(await loadLesson(L(5))).toEqual({ kind: 'error' });
  });
});

it('the month list and "Continue watching" are extras: without them the page still works', async () => {
  const lesson = { classId: C1, month: '2026-10-01' } as MyLesson;
  refuse(404, 'NOT_FOUND');
  expect(await loadSiblings(lesson)).toBeNull();
  expect(log).not.toHaveBeenCalled();
  refuse(500, 'INTERNAL');
  expect(await loadSiblings(lesson)).toBeNull();
  expect(await loadContinueWatching()).toBeNull();
  expect(log).toHaveBeenCalledTimes(2);
});
