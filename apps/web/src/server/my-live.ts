import 'server-only';
import type { MyLiveResponse, MyLiveSession } from '@remix/types/api';
import { redirect } from 'next/navigation';
import { TENANT_PATHS } from '@/lib/paths';
import { getApi, problemCode } from './api';
import { getRequestContext } from './request';

export interface MyLive {
  joinName: string;
  today: MyLiveSession[];
  upcoming: MyLiveSession[];
  past: MyLiveSession[];
}

/** LIV-04 — the three lists of the Live tab. None of them holds a link. */
export async function loadMyLive(): Promise<MyLive | null> {
  try {
    const api = await getApi();
    const [today, upcoming, past]: MyLiveResponse[] = await Promise.all(
      (['today', 'upcoming', 'past'] as const).map((range) =>
        api.call('myLive', { query: { range } }),
      ),
    );
    return {
      joinName: today!.joinName,
      today: today!.items,
      upcoming: upcoming!.items,
      past: past!.items,
    };
  } catch (err) {
    const code = problemCode(err);
    if (code === 'UNAUTHENTICATED') redirect(TENANT_PATHS.studentLogin);
    const { requestId } = await getRequestContext();
    console.error('GET /me/live failed', { code: code ?? 'NO_PROBLEM_RESPONSE', requestId });
    return null;
  }
}
