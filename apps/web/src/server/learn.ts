import 'server-only';
import {
  idParamsSchema,
  type ContinueWatching,
  type ErrorCode,
  type MyClassLessonsResponse,
  type MyLesson,
} from '@remix/types/api';
import { notFound, redirect } from 'next/navigation';
import { cache } from 'react';
import { classHref } from '@/lib/learn';
import { TENANT_PATHS } from '@/lib/paths';
import { getApi, problemCode } from './api';
import { getRequestContext } from './request';

/** Code and request id only: never the session, the title or the response body. */
async function logFailure(what: string, code: ErrorCode | null): Promise<void> {
  const { requestId } = await getRequestContext();
  console.error(`${what} failed`, { code: code ?? 'NO_PROBLEM_RESPONSE', requestId });
}

/** An address that is not an id at all is a 404, not a failed request. */
function mustBeId(id: string): void {
  if (!idParamsSchema.safeParse({ id }).success) notFound();
}

/**
 * LES-08 — one month of a class. A class that is not the student's is a 404. A month that is not
 * (an old link, a typed address) goes to the class's own choice of month.
 */
export async function loadClassLessons(
  classId: string,
  month: string | undefined,
): Promise<MyClassLessonsResponse | null> {
  mustBeId(classId);
  try {
    return await (await getApi()).call('myClassLessons', { params: { id: classId }, query: { month } });
  } catch (err) {
    const code = problemCode(err);
    if (code === 'UNAUTHENTICATED') redirect(TENANT_PATHS.studentLogin);
    if (code === 'NOT_FOUND') {
      if (month) redirect(classHref(classId));
      notFound();
    }
    await logFailure('GET /me/classes/:id/lessons', code);
    return null;
  }
}

export type LoadedLesson = { kind: 'open'; lesson: MyLesson } | { kind: 'locked' } | { kind: 'error' };

/** LES-06/07 — the lesson, if the API says this student may open it. Cached for the page's title. */
export const loadLesson = cache(async (id: string): Promise<LoadedLesson> => {
  mustBeId(id);
  try {
    return { kind: 'open', lesson: await (await getApi()).call('myLesson', { params: { id } }) };
  } catch (err) {
    const code = problemCode(err);
    if (code === 'UNAUTHENTICATED') redirect(TENANT_PATHS.studentLogin);
    if (code === 'NOT_FOUND') notFound();
    if (code === 'PAYMENT_REQUIRED') return { kind: 'locked' };
    await logFailure('GET /me/lessons/:id', code);
    return { kind: 'error' };
  }
});

/** The other lessons of the month, beside the player. The page works without them. */
export async function loadSiblings(lesson: MyLesson): Promise<MyClassLessonsResponse | null> {
  try {
    return await (
      await getApi()
    ).call('myClassLessons', { params: { id: lesson.classId }, query: { month: lesson.month } });
  } catch (err) {
    const code = problemCode(err);
    // Expected for a free preview of a class the student is not in.
    if (code !== 'NOT_FOUND') await logFailure('GET /me/classes/:id/lessons', code);
    return null;
  }
}

/** LES-09 — for the home page, which works without it. */
export async function loadContinueWatching(): Promise<ContinueWatching['item']> {
  try {
    return (await (await getApi()).call('continueWatching')).item;
  } catch (err) {
    await logFailure('GET /me/continue-watching', problemCode(err));
    return null;
  }
}
