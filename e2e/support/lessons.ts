import { createHmac } from 'node:crypto';
import { expect, type BrowserContext, type Page, type Route } from '@playwright/test';
import { API_PORT, VIDEO_PLAYER_ORIGIN, VIDEO_UPLOAD_ORIGIN } from './env';
import { pageApi } from './money';

/**
 * Stand-ins for the video service (upload host and player) and the steps the lesson journeys share.
 * The API runs its mock provider: a video is "processing" the first time the API asks about it and
 * finished the next time, and the API asks only when a webhook or "Check again" tells it to.
 */

/**
 * Answers as the video service would (TUS). `dropFirst`: the first piece is lost on the way.
 * `hold`: the last piece waits for `release()`.
 */
export async function fakeVideoService(
  page: Page,
  { dropFirst = false, hold = false }: { dropFirst?: boolean; hold?: boolean } = {},
) {
  let received = 0;
  let size = 0;
  let failures = dropFirst ? 1 : 0;
  let release = () => {};
  const held = hold ? new Promise<void>((resolve) => (release = resolve)) : Promise.resolve();
  const signed: boolean[] = [];
  const videoIds = new Set<string>();
  const cors = {
    'access-control-allow-origin': '*',
    'access-control-expose-headers': 'Location, Upload-Offset, Upload-Length',
  };
  await page.context().route(`${VIDEO_UPLOAD_ORIGIN}/**`, async (route: Route) => {
    const request = route.request();
    const headers = request.headers();
    signed.push('authorizationsignature' in headers);
    if (headers.videoid) videoIds.add(headers.videoid);
    if (request.method() === 'POST') {
      size = Number(headers['upload-length']);
      return route.fulfill({ status: 201, headers: { ...cors, location: `${VIDEO_UPLOAD_ORIGIN}/tus/1` } });
    }
    if (request.method() === 'HEAD')
      return route.fulfill({
        status: 200,
        headers: { ...cors, 'upload-offset': String(received), 'upload-length': String(size) },
      });
    if (failures-- > 0) return route.abort('connectionreset');
    received += Number(headers['content-length'] ?? request.postDataBuffer()?.length ?? 0) || size - received;
    if (received >= size) await held;
    return route.fulfill({ status: 204, headers: { ...cors, 'upload-offset': String(received) } });
  });
  return {
    release: () => release(),
    signed,
    done: () => size > 0 && received >= size,
    /** The provider's ids of the videos that were uploaded, from the signed headers. */
    videoIds: () => [...videoIds],
  };
}

/**
 * A player that speaks player.js like Bunny's, with a button for each thing the journeys need.
 * `data-heard` counts the events the page listens to, `data-start` is the second it was told to start at.
 */
const PLAYER = `<!doctype html><title>player</title><body style="margin:0;background:#dfe6ee">
<button id="b1">watch</button><button id="b2">stop</button><script>
const heard = new Set();
const emit = (event, value) => { if (event === 'ready' || heard.has(event))
  parent.postMessage(JSON.stringify({ context: 'player.js', version: '0.0.11', event, value }), '*'); };
addEventListener('message', (e) => { const m = JSON.parse(e.data);
  if (m.method === 'addEventListener') { heard.add(m.value); document.body.dataset.heard = heard.size; } });
b1.onclick = () => { emit('play'); emit('timeupdate', { seconds: 30, duration: 60 }); };
b2.onclick = () => emit('pause');
document.body.dataset.start = new URLSearchParams(location.search).get('t') ?? '';
emit('ready');
</script>`;

export async function servePlayer(context: BrowserContext): Promise<void> {
  await context.route(`${VIDEO_PLAYER_ORIGIN}/**`, (route) =>
    route.fulfill({ contentType: 'text/html', body: PLAYER }),
  );
}

/**
 * The provider's webhook, sent to the real endpoint. Signed here on its own, as Bunny does it, with
 * the public key of the mock library (apps/api/src/integrations/video/video.mock.ts).
 */
export async function videoWebhook(videoId: string, key = 'mock-read-only-key'): Promise<number> {
  const body = JSON.stringify({ VideoLibraryId: 1, VideoGuid: videoId, Status: 3 });
  const res = await fetch(`http://127.0.0.1:${API_PORT}/api/v1/webhooks/bunny`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-bunnystream-signature-version': 'v1',
      'x-bunnystream-signature-algorithm': 'hmac-sha256',
      'x-bunnystream-signature': createHmac('sha256', key).update(body).digest('hex'),
    },
    body,
  });
  return res.status;
}

const lessons = '/api/v1/admin/lessons';

/** A paid video lesson that is ready, through the staff API ("Check again" until it is encoded). */
export async function addReadyVideo(
  staff: Page,
  lesson: { classId: string; month: string; title: string; notes?: string; access?: 'paid' | 'free' },
): Promise<string> {
  const added = await pageApi<{ lesson: { id: string } }>(staff, 'POST', `${lessons}/video`, {
    access: 'paid', ...lesson,
  });
  expect(added.status, JSON.stringify(added.body)).toBe(201);
  const { id } = added.body.lesson;
  const check = async () =>
    (await pageApi<{ status: string }>(staff, 'POST', `${lessons}/${id}/video/refresh`, {})).body.status;
  expect(await check()).toBe('processing');
  expect(await check()).toBe('ready');
  return id;
}

interface StartedTute {
  lesson: { id: string };
  upload: { url: string; headers: Record<string, string> };
}

/** PUT the file to real storage, submit it, and wait for the real check. */
async function finishTute(staff: Page, started: { status: number; body: StartedTute }, pdf: Buffer) {
  expect(started.status, JSON.stringify(started.body)).toBe(201);
  const { lesson, upload } = started.body;
  const put = await fetch(upload.url, { method: 'PUT', headers: upload.headers, body: new Uint8Array(pdf) });
  expect(put.status).toBe(200);
  expect((await pageApi(staff, 'POST', `${lessons}/${lesson.id}/tute/submit`, {})).status).toBe(200);
  await expect
    .poll(async () => (await listedLessons(staff, '')).find((l) => l.id === lesson.id)?.tute?.status, { timeout: 30_000 })
    .toBe('ready');
  return lesson.id;
}

/** Attach a PDF to a lesson. */
export async function attachTute(staff: Page, lessonId: string, name: string, pdf: Buffer): Promise<void> {
  const file = { name, sizeBytes: pdf.length };
  await finishTute(staff, await pageApi<StartedTute>(staff, 'POST', `${lessons}/${lessonId}/tute`, file), pdf);
}

/** A lesson that is a PDF. */
export async function addPdfLesson(
  staff: Page,
  lesson: { classId: string; month: string; title: string; access: 'paid' | 'free' },
  name: string,
  pdf: Buffer,
): Promise<string> {
  const body = { ...lesson, file: { name, sizeBytes: pdf.length } };
  return finishTute(staff, await pageApi<StartedTute>(staff, 'POST', `${lessons}/pdf`, body), pdf);
}

export interface ListedLesson {
  id: string;
  title: string;
  status: string;
  tute: { status: string } | null;
}
export const listedLessons = async (staff: Page, search: string): Promise<ListedLesson[]> =>
  (await pageApi<{ items: ListedLesson[] }>(staff, 'GET', `${lessons}?q=${search}`)).body.items;

/** Delete the lessons a journey made. */
export async function deleteLessons(staff: Page, ids: readonly string[]): Promise<void> {
  for (const id of ids)
    // With a body, because the API only takes JSON requests (CSRF guard).
    expect((await pageApi(staff, 'DELETE', `${lessons}/${id}`, {})).status).toBe(204);
}

/** The list entry of a lesson on the admin page: a table row on a computer, a card on a phone. */
export const lessonEntry = (page: Page, mobile: boolean, title: string) =>
  mobile
    ? page.getByRole('list', { name: 'Lessons' }).getByRole('button', { name: new RegExp(title) })
    : page.getByRole('row', { name: new RegExp(title) });
