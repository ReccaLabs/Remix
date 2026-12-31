// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ToastProvider } from '@remix/ui';
import type { Lesson } from '@remix/types/api';
import { NextIntlClientProvider } from 'next-intl';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import common from '../../../messages/en/common.json';
import lessons from '../../../messages/en/lessons.json';
import uploads from '../../../messages/en/uploads.json';
import { expectNoAxeViolations } from '../../../test/axe';
import { UploadsProvider } from '../uploads/uploads-provider';
import { LessonsPanel } from './lessons-panel';
import { LessonsToolbar } from './lessons-toolbar';

const { router, uploadVideo, putFile } = vi.hoisted(() => ({
  router: { push: vi.fn(), refresh: vi.fn() },
  uploadVideo: vi.fn(),
  putFile: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('@/lib/uploads/tus-video', () => ({ uploadVideo }));
vi.mock('@/lib/uploads/put-file', async (original) => ({ ...(await original<object>()), putFile }));

const id = (n: number) => `0193f1c2-7b1d-4c3e-9a4f-${String(n).padStart(12, '0')}`;
const PHYSICS = { id: id(1), name: 'Physics' };
const lesson = (over: Partial<Lesson> = {}): Lesson => ({
  id: id(10),
  classId: PHYSICS.id,
  className: PHYSICS.name,
  month: '2026-10-01',
  title: 'Doppler effect',
  notes: null,
  source: 'video',
  access: 'paid',
  status: 'ready',
  releaseAt: '2026-10-03T05:30:00.000Z',
  durationSec: 3480,
  youtubeId: null,
  tute: null,
  views: 0,
  createdAt: '2026-10-01T00:00:00.000Z',
  ...over,
});
const target = { endpoint: 'https://v.test/tus', headers: {}, expiresAt: '2026-10-01T01:00:00.000Z' };
const tuteUpload = { url: 'https://s.test/put', headers: {}, expiresAt: '2026-10-01T00:10:00.000Z' };
const pdf = new File(['%PDF'], 'Sound.pdf', { type: 'application/pdf' });
const mp4 = new File(['film'], 'doppler.mp4', { type: 'video/mp4' });

type Answer = { status?: number; body?: unknown };
function api(answers: Record<string, Answer> = {}) {
  const calls: { key: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const key = `${init?.method ?? 'GET'} ${String(url).replace('/api/v1/admin/lessons', '')}`;
      calls.push({ key, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      const { status = 200, body } = answers[key] ?? { status: 500, body: undefined };
      if (status === 204) return new Response(null, { status });
      return new Response(
        JSON.stringify(status >= 400 ? { type: 'about:blank', title: 'x', status, code: 'INTERNAL', requestId: 'r', ...(body as object) } : body),
        { status, headers: { 'content-type': status >= 400 ? 'application/problem+json' : 'application/json' } },
      );
    }),
  );
  return calls;
}

function tree(props: Partial<ComponentProps<typeof LessonsPanel>> = {}) {
  return (
    <NextIntlClientProvider locale="en" timeZone="Asia/Colombo" messages={{ common, lessons, uploads } as never}>
      <ToastProvider regionLabel="Notices" dismissLabel="Dismiss">
        <UploadsProvider>
          <LessonsPanel
            heading={<h1>Lessons</h1>}
            toolbar={null}
            items={[lesson()]}
            filtered={false}
            classes={[PHYSICS, { id: id(2), name: 'Chemistry' }]}
            month="2026-10-01"
            canWrite
            {...props}
          />
        </UploadsProvider>
      </ToastProvider>
    </NextIntlClientProvider>
  );
}
const table = () => within(screen.getByRole('table'));
const openFirst = () => userEvent.click(table().getAllByRole('row')[1]!);
const drawer = () => within(screen.getByRole('dialog'));

beforeEach(() => {
  uploadVideo.mockReset().mockResolvedValue(undefined);
  putFile.mockReset().mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('lessons list (9a, 9d)', () => {
  it('names the state in words, also in the phone cards, and has no axe problems', async () => {
    const { container } = render(
      tree({
        items: [
          lesson({ views: 1284, tute: { name: 'Sound.pdf', sizeBytes: 100, status: 'ready', failure: null } }),
          lesson({ id: id(11), title: 'Intro', source: 'youtube', access: 'free', status: 'scheduled' }),
        ],
      }),
    );
    const [, first, second] = table().getAllByRole('row');
    expect(first).toHaveTextContent('Physics · Oct 2026');
    expect(first).toHaveTextContent('Protected video');
    expect(first).toHaveTextContent('PDF attached');
    expect(first).toHaveTextContent('Sat, Oct 3');
    expect(first).toHaveTextContent('1,284');
    expect(second).toHaveTextContent('Not available yet');
    expect(second).toHaveTextContent('Scheduled');
    expect(screen.getAllByText('1,284 views')).toHaveLength(1);
    expect(second).toHaveTextContent('Everyone (free)');
    expect(screen.getByRole('button', { name: /Doppler effect.*Ready/ })).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it('tells an empty list from an empty search and from having no class', () => {
    const { rerender } = render(tree({ items: [] }));
    expect(screen.getAllByText('No lessons yet')).not.toHaveLength(0);
    rerender(tree({ items: [], filtered: true }));
    expect(screen.getAllByText('No lessons match')).not.toHaveLength(0);
    rerender(tree({ items: [], classes: [] }));
    expect(screen.getAllByText('You have no classes yet')).not.toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Add lesson' })).not.toBeInTheDocument();
  });

  it('opens nothing for somebody who may only read', () => {
    render(tree({ canWrite: false }));
    expect(screen.queryByRole('button', { name: 'Add lesson' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Doppler/ })).not.toBeInTheDocument();
  });

  it('looks again only while the server works on something', () => {
    vi.useFakeTimers();
    const { rerender } = render(tree());
    act(() => vi.advanceTimersByTime(120_000));
    expect(router.refresh).not.toHaveBeenCalled();
    rerender(tree({ items: [lesson({ status: 'processing' })] }));
    act(() => vi.advanceTimersByTime(60_000));
    expect(router.refresh).toHaveBeenCalledTimes(2);
  });
});

it('the toolbar keeps the chosen kind when another filter changes', async () => {
  render(
    <NextIntlClientProvider locale="en" timeZone="Asia/Colombo" messages={{ lessons } as never}>
      <LessonsToolbar query={{ source: 'pdf' }} classes={[PHYSICS]} months={['2026-10-01']} />
    </NextIntlClientProvider>,
  );
  await userEvent.selectOptions(screen.getByLabelText('Class'), PHYSICS.id);
  expect(router.push).toHaveBeenCalledWith(`/admin/lessons?classId=${PHYSICS.id}&source=pdf`);
  expect(screen.getByRole('link', { name: 'PDF' })).toHaveAttribute('aria-current', 'page');
  expect(screen.getByRole('link', { name: 'All' })).toHaveAttribute('href', '/admin/lessons');
});

describe('add lesson (9b, 9c)', () => {
  const start = async (props: Parameters<typeof tree>[0] = {}) => {
    const view = render(tree({ classId: PHYSICS.id, ...props }));
    await userEvent.click(screen.getByRole('button', { name: 'Add lesson' }));
    return view;
  };

  it('says what is missing and sends nothing', async () => {
    const calls = api();
    const { container } = await start({ classId: undefined });
    await userEvent.click(drawer().getByRole('button', { name: 'Save and upload' }));
    expect(await drawer().findByText('Choose a video file.')).toBeInTheDocument();
    expect(drawer().getByLabelText('Class')).toBeInvalid();
    expect(drawer().getByLabelText('Title')).toBeInvalid();
    expect(calls).toEqual([]);
    await expectNoAxeViolations(container);
  });

  it('creates a video lesson, then uploads the video and its PDF; the tray stays after closing', async () => {
    const calls = api({
      'POST /video': { status: 201, body: { lesson: lesson({ status: 'uploading' }), upload: target } },
      [`POST /${id(10)}/tute`]: { status: 201, body: { lesson: lesson(), upload: tuteUpload } },
      [`POST /${id(10)}/tute/submit`]: { body: lesson() },
      [`POST /${id(10)}/video/refresh`]: { body: lesson({ status: 'processing' }) },
    });
    let finish = () => {};
    uploadVideo.mockImplementation(({ onProgress }: { onProgress: (n: number) => void }) => {
      onProgress(2);
      return new Promise<void>((resolve) => (finish = resolve));
    });
    await start();
    await userEvent.type(drawer().getByLabelText('Title'), 'Doppler effect');
    await userEvent.upload(drawer().getByLabelText('Video file'), mp4);
    await userEvent.upload(drawer().getByLabelText(/Attach a tute/), pdf);
    await userEvent.click(drawer().getByRole('button', { name: 'Save and upload' }));

    expect(await drawer().findByText('“Doppler effect” is saved.')).toBeInTheDocument();
    expect(calls[0]).toEqual({
      key: 'POST /video',
      body: { classId: PHYSICS.id, month: '2026-10-01', title: 'Doppler effect', notes: null, access: 'paid' },
    });
    expect(uploadVideo).toHaveBeenCalledWith(expect.objectContaining({ file: mp4, target }));
    await waitFor(() => expect(calls.map((c) => c.key)).toContain(`POST /${id(10)}/tute/submit`));
    expect(calls.find((c) => c.key.endsWith('/tute'))?.body).toEqual({ name: 'Sound.pdf', sizeBytes: 4 });

    await userEvent.click(drawer().getByRole('button', { name: 'Close' }));
    const tray = within(screen.getByRole('complementary', { name: 'Uploads' }));
    expect(tray.getByRole('progressbar', { name: 'Doppler effect: doppler.mp4' })).toHaveAttribute('aria-valuenow', '50');
    const leaving = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(true);

    await act(async () => finish());
    await waitFor(() => expect(tray.queryByRole('progressbar')).not.toBeInTheDocument());
    const later = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(later);
    expect(later.defaultPrevented).toBe(false);
  });

  it('warns that YouTube is not protected, offers no paid choice and saves', async () => {
    const calls = api({ 'POST /youtube': { status: 201, body: lesson({ source: 'youtube' }) } });
    await start();
    await userEvent.click(drawer().getByRole('radio', { name: 'YouTube link' }));
    expect(drawer().getByText(/YouTube videos are not protected/)).toBeInTheDocument();
    expect(drawer().queryByLabelText('Who can watch')).not.toBeInTheDocument();
    await userEvent.type(drawer().getByLabelText('Title'), 'Intro');
    await userEvent.type(drawer().getByLabelText('YouTube link', { selector: 'input[type=url]' }), 'https://youtu.be/dQw4w9WgXcQ');
    await userEvent.click(drawer().getByRole('button', { name: 'Save lesson' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(calls[0]?.body).not.toHaveProperty('access');
    expect(router.refresh).toHaveBeenCalled();
    expect(uploadVideo).not.toHaveBeenCalled();
  });

  it('keeps the form and explains when the video service is down', async () => {
    api({ 'POST /video': { status: 503, body: { code: 'VIDEO_PROVIDER_UNAVAILABLE' } } });
    await start();
    await userEvent.type(drawer().getByLabelText('Title'), 'Doppler');
    await userEvent.upload(drawer().getByLabelText('Video file'), mp4);
    await userEvent.click(drawer().getByRole('button', { name: 'Save and upload' }));
    expect(await drawer().findByText(/video service isn't answering/)).toBeInTheDocument();
    expect(drawer().getByLabelText('Title')).toHaveValue('Doppler');
    expect(uploadVideo).not.toHaveBeenCalled();
  });
});

describe('one lesson', () => {
  it('sends only the changes', async () => {
    const calls = api({ [`PATCH /${id(10)}`]: { body: lesson() } });
    const { container } = render(tree());
    await openFirst();
    expect(drawer().getByLabelText('Release')).toHaveValue('2026-10-03T11:00');
    await expectNoAxeViolations(container);
    await userEvent.selectOptions(drawer().getByLabelText('Who can watch'), 'free');
    await userEvent.click(drawer().getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(calls).toEqual([{ key: `PATCH /${id(10)}`, body: { access: 'free' } }]));
    expect(await screen.findByText('Changes saved', { selector: 'p' })).toBeInTheDocument();
  });

  it('continues an unfinished video with the same file, and can check again', async () => {
    const calls = api({
      [`POST /${id(10)}/video/upload`]: { body: target },
      [`POST /${id(10)}/video/refresh`]: { body: lesson({ status: 'uploading' }) },
    });
    uploadVideo.mockReturnValue(new Promise(() => {}));
    render(tree({ items: [lesson({ status: 'uploading', durationSec: null })] }));
    await openFirst();
    await userEvent.click(drawer().getByRole('button', { name: 'Check again' }));
    expect(await screen.findByText('The video has not arrived completely yet.')).toBeInTheDocument();
    await userEvent.upload(drawer().getByLabelText('Continue upload'), mp4);
    await waitFor(() => expect(uploadVideo).toHaveBeenCalled());
    expect(calls.at(-1)?.key).toBe(`POST /${id(10)}/video/upload`);
    expect(drawer().getByRole('progressbar')).toBeInTheDocument();
  });

  it('explains a refused PDF and takes another one', async () => {
    const calls = api({
      [`POST /${id(10)}/tute`]: { status: 201, body: { lesson: lesson(), upload: tuteUpload } },
      [`POST /${id(10)}/tute/submit`]: { body: lesson() },
    });
    render(tree({ items: [lesson({ tute: { name: 'Old.pdf', sizeBytes: 2048, status: 'failed', failure: 'password' } })] }));
    await openFirst();
    expect(drawer().getByText('Not accepted')).toBeInTheDocument();
    expect(drawer().getByText(/This PDF has a password/)).toBeInTheDocument();
    await userEvent.upload(drawer().getByLabelText('Upload another PDF'), pdf);
    await waitFor(() => expect(calls.map((c) => c.key)).toEqual([`POST /${id(10)}/tute`, `POST /${id(10)}/tute/submit`]));
    expect(putFile).toHaveBeenCalledWith(expect.objectContaining({ url: tuteUpload.url, file: pdf }));
  });

  it('removes a working PDF only after a question, and never offers it for a PDF lesson', async () => {
    const calls = api({ [`DELETE /${id(10)}/tute`]: { status: 204 } });
    const tute = { name: 'Sound.pdf', sizeBytes: 2048, status: 'ready', failure: null } as const;
    const { rerender } = render(tree({ items: [lesson({ tute })] }));
    await openFirst();
    expect(drawer().queryByLabelText(/Upload/)).not.toBeInTheDocument();
    await userEvent.click(drawer().getByRole('button', { name: 'Remove PDF' }));
    const question = within(screen.getByRole('alertdialog'));
    expect(calls).toEqual([]);
    await userEvent.click(question.getByRole('button', { name: 'Remove PDF' }));
    await waitFor(() => expect(calls.map((c) => c.key)).toEqual([`DELETE /${id(10)}/tute`]));
    rerender(tree({ items: [lesson({ source: 'pdf', tute })] }));
    expect(drawer().getByRole('button', { name: 'Download' })).toBeInTheDocument();
    expect(drawer().queryByRole('button', { name: 'Remove PDF' })).not.toBeInTheDocument();
  });

  it('deletes after a question', async () => {
    const calls = api({ [`DELETE /${id(10)}`]: { status: 204 } });
    render(tree());
    await openFirst();
    await userEvent.click(drawer().getByRole('button', { name: 'Delete lesson' }));
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete lesson' }));
    await waitFor(() => expect(calls.map((c) => c.key)).toEqual([`DELETE /${id(10)}`]));
    expect(await screen.findByText('Lesson deleted', { selector: 'p' })).toBeInTheDocument();
    expect(router.refresh).toHaveBeenCalled();
  });
});
