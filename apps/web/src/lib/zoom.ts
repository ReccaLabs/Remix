import { ApiError, completeZoomConnectSchema } from '@remix/types/api';

/** LIV-01 — what the API's callback put into the address after Zoom (ADR 0011 §1). */
export type ZoomReturn =
  { kind: 'code'; state: string; code: string } | { kind: 'refused' } | null;

/**
 * Read the one-time state and code from the URL fragment and remove the fragment from the
 * address bar and the history entry straight away, before anything else can see them.
 */
export function readZoomReturn(
  location: Pick<Location, 'hash' | 'pathname' | 'search'>,
  history: Pick<History, 'replaceState' | 'state'>,
): ZoomReturn {
  const raw = location.hash.startsWith('#') ? location.hash.slice(1) : location.hash;
  const params = new URLSearchParams(raw);
  if (!params.has('state') && !params.has('code') && !params.has('refused')) return null;
  history.replaceState(history.state, '', `${location.pathname}${location.search}`);
  const parsed = completeZoomConnectSchema.safeParse({
    state: params.get('state'),
    code: params.get('code'),
  });
  return parsed.success ? { kind: 'code', ...parsed.data } : { kind: 'refused' };
}

/** A message key under `settings.integrations.zoom.problems`, or null for any other failure. */
export function zoomProblem(err: unknown) {
  if (!(err instanceof ApiError)) return null;
  const path = err.problem.errors?.[0]?.path;
  if (path === 'state' || path === 'code' || path === 'account') return path;
  return err.problem.code === 'MEETING_PROVIDER_UNAVAILABLE' ? 'unavailable' : null;
}
