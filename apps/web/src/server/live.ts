import 'server-only';
import {
  ApiError,
  type ListLiveResponse,
  type LiveRange,
  type LiveSession,
} from '@remix/types/api';
import { notFound, redirect } from 'next/navigation';
import { TENANT_PATHS } from '@/lib/paths';
import { getApi, problemCode } from './api';
import { getRequestContext } from './request';

/** Loaders of the admin Live classes screens, with the rules of `server/classes.ts`. */

type Loaded<T> = { ok: true; data: T } | { ok: false };

async function failed(what: string, err: unknown): Promise<{ ok: false }> {
  const code = problemCode(err);
  if (code === 'UNAUTHENTICATED') redirect(TENANT_PATHS.staffLogin);
  const { requestId } = await getRequestContext();
  console.error(`${what} failed`, { code: code ?? 'NO_PROBLEM_RESPONSE', requestId });
  return { ok: false };
}

export async function loadLive(range: LiveRange, page = 1): Promise<Loaded<ListLiveResponse>> {
  try {
    return { ok: true, data: await (await getApi()).call('listLive', { query: { range, page } }) };
  } catch (err) {
    return failed('GET /admin/live', err);
  }
}

export async function loadLiveSession(id: string): Promise<Loaded<LiveSession>> {
  try {
    return { ok: true, data: await (await getApi()).call('getLive', { params: { id } }) };
  } catch (err) {
    if (err instanceof ApiError && (err.status === 404 || err.status === 400)) notFound();
    return failed('GET /admin/live/:id', err);
  }
}
