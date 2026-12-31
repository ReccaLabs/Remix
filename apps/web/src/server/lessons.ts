import 'server-only';
import type { ListLessonsResponse, VideoUsage } from '@remix/types/api';
import { redirect } from 'next/navigation';
import type { LessonsQuery } from '@/lib/lessons';
import { TENANT_PATHS } from '@/lib/paths';
import { getApi, problemCode } from './api';
import type { Loaded } from './classes';
import { getRequestContext } from './request';

/** LES-01 — the lessons this person may see. A failure becomes an in-page error, as for classes. */
export async function loadLessons(query: LessonsQuery): Promise<Loaded<ListLessonsResponse>> {
  try {
    return { ok: true, data: await (await getApi()).call('listLessons', { query }) };
  } catch (err) {
    const code = problemCode(err);
    if (code === 'UNAUTHENTICATED') redirect(TENANT_PATHS.staffLogin);
    const { requestId } = await getRequestContext();
    console.error('GET /admin/lessons failed', { code: code ?? 'NO_PROBLEM_RESPONSE', requestId });
    return { ok: false };
  }
}

/** LES-11 — video of this month. The page works without it, so a failure only hides the figure. */
export async function loadVideoUsage(): Promise<VideoUsage | null> {
  try {
    return await (await getApi()).call('videoUsage');
  } catch (err) {
    const { requestId } = await getRequestContext();
    console.error('GET /admin/usage/video failed', {
      code: problemCode(err) ?? 'NO_PROBLEM_RESPONSE',
      requestId,
    });
    return null;
  }
}
