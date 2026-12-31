import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { KAMAL, PASSWORD } from '../support/accounts';
import { loginStaffCached, loginStudentOnAnyDevice } from '../support/auth';
import { expectNoSeriousA11yViolations } from '../support/axe';
import { tenantUrl, VIDEO_PLAYER_ORIGIN } from '../support/env';
import { hydrated } from '../support/hydration';
import { colomboMonth, pageApi, prepareStudents, reversePaymentsFor } from '../support/money';
import { watchPageHealth } from '../support/page-health';
import { onePagePdf } from '../support/pdf';

const YOUTUBE = 'https://www.youtube-nocookie.com';

/** A player that speaks player.js like Bunny's, with a button for each thing the journey needs. */
const PLAYER = `<!doctype html><title>player</title><body style="margin:0;background:#dfe6ee">
<button id="b1">watch</button><button id="b2">stop</button><script>
const heard = new Set();
const emit = (event, value) => { if (event === 'ready' || heard.has(event))
  parent.postMessage(JSON.stringify({ context: 'player.js', version: '0.0.11', event, value }), '*'); };
addEventListener('message', (e) => { const m = JSON.parse(e.data);
  if (m.method === 'addEventListener') { heard.add(m.value); document.body.dataset.heard = heard.size; } });
b1.onclick = () => { emit('play'); emit('timeupdate', { seconds: 30, duration: 60 }); };
b2.onclick = () => emit('pause');
emit('ready');
</script>`;

/** The page at every design width: nothing sticks out sideways, axe is clean, one picture each. */
async function look(page: Page, info: TestInfo, name: string) {
  const size = page.viewportSize();
  for (const width of info.project.name === 'mobile-chrome' ? [360, 390] : [768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name} at ${width}`).toBe(true);
    await page.waitForTimeout(150); // the new size is painted
    await page.screenshot({ path: info.outputPath(`${name}-${width}.png`) });
    await expectNoSeriousA11yViolations(page);
  }
  if (size) await page.setViewportSize(size);
}

test('LES-06..09: a locked month opens after payment, the video plays with the watermark and resumes, a free preview plays from YouTube', async ({
  browser,
  page: staff,
}, info) => {
  test.slow();
  const mobile = info.project.name === 'mobile-chrome';
  const month = colomboMonth(0);
  const [student] = await prepareStudents({ from: mobile ? 1970 : 1940, count: 1, months: [month] });
  if (!student) throw new Error('No journey student');
  const stamp = `S${Date.now()}`;
  const video = `${stamp} Waves and the wave equation`;
  const free = `${stamp} How to study`;
  const made: string[] = [];
  const context = await browser.newContext({
    ...info.project.use,
    extraHTTPHeaders: { 'x-forwarded-for': `10.42.0.${mobile ? 2 : 1}` },
  });
  const page = await context.newPage();
  // A repeated run meets the device limit at login, which answers 403 on purpose.
  const health = await watchPageHealth(page, { ignore: [/auth\/student\/login/] });
  const youtube: string[] = [];
  await context.route(`${VIDEO_PLAYER_ORIGIN}/**`, (route) => route.fulfill({ contentType: 'text/html', body: PLAYER }));
  await context.route(/youtube|ytimg|google/, (route) => {
    youtube.push(route.request().url());
    return route.fulfill({ contentType: 'text/html', body: '<title>youtube</title>' });
  });
  const lessonLink = (title: string) => page.getByRole('link', { name: new RegExp(title) });

  try {
    await loginStaffCached(staff, 'kamalphysics', KAMAL.email, PASSWORD, KAMAL.seedPhone);
    await reversePaymentsFor(staff, student.studentId, student.lineIds, 'Lesson journey reset');
    const details = { classId: student.classId, month };
    const added = await pageApi<{ lesson: { id: string } }>(staff, 'POST', '/api/v1/admin/lessons/video', {
      ...details, title: video, notes: 'Read page 12.\nTry Q3 to Q8.', access: 'paid',
    });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    const videoId = added.body.lesson.id;
    made.push(videoId);
    expect((await pageApi<{ status: string }>(staff, 'POST', `/api/v1/admin/lessons/${videoId}/video/refresh`, {})).body.status).toBe('ready');
    const link = await pageApi<{ id: string }>(staff, 'POST', '/api/v1/admin/lessons/youtube', {
      ...details, title: free, url: 'https://youtu.be/dQw4w9WgXcQ',
    });
    expect(link.status, JSON.stringify(link.body)).toBe(201);
    made.push(link.body.id);

    // A tute on the video lesson, through real storage and the real check.
    const pdf = onePagePdf();
    const tute = `/api/v1/admin/lessons/${videoId}/tute`;
    const started = await pageApi<{ upload: { url: string; headers: Record<string, string> } }>(staff, 'POST', tute, {
      name: 'Waves.pdf', sizeBytes: pdf.length,
    });
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    const { url, headers } = started.body.upload;
    expect((await fetch(url, { method: 'PUT', headers, body: new Uint8Array(pdf) })).status).toBe(200);
    expect((await pageApi(staff, 'POST', `${tute}/submit`, {})).status).toBe(200);
    await expect
      .poll(async () => (await pageApi<{ items: { id: string; tute: { status: string } | null }[] }>(staff, 'GET', `/api/v1/admin/lessons?q=${stamp}`)).body.items.find((l) => l.id === videoId)?.tute?.status, { timeout: 30_000 })
      .toBe('ready');

    // Not paid: the title is there, nothing opens, and the address of the lesson is locked too.
    await loginStudentOnAnyDevice(page, 'kamalphysics', student.phone.replace('+94', '0'), PASSWORD);
    await page.getByRole('region', { name: 'Your classes' }).getByRole('link', { name: new RegExp(student.className) }).click();
    await expect(page.getByRole('heading', { level: 1, name: student.className })).toBeVisible();
    await expect(page.getByRole('link', { name: /^Pay LKR .* to unlock/ })).toBeVisible();
    await expect(page.getByText(video)).toBeVisible();
    await expect(lessonLink(video)).toHaveCount(0);
    await look(page, info, 'class-locked');
    await page.goto(tenantUrl('kamalphysics', `/app/lessons/${videoId}`));
    await expect(page.getByRole('heading', { level: 1, name: 'This lesson is locked' })).toBeAttached();
    await expect(page.getByText(video)).toHaveCount(0);
    await look(page, info, 'lesson-locked');

    const paid = await pageApi(staff, 'POST', '/api/v1/admin/payments/cash', {
      studentId: student.studentId, lineIds: student.lineIds, cashReceivedCents: student.feeCents, idempotencyKey: randomUUID(),
    });
    expect(paid.status).toBe(200);

    // By the links, as a student goes: only the full load gives the lesson page its own policy.
    await page.goto(tenantUrl('kamalphysics', '/app/classes'));
    await page.getByRole('link', { name: `Open class ${student.className}` }).click();
    const loaded = page.waitForResponse((res) => res.url().endsWith(`/app/lessons/${videoId}`));
    await lessonLink(video).click();
    const response = await loaded;
    expect(response.headers()['content-security-policy']).toContain(`frame-src ${VIDEO_PLAYER_ORIGIN} ${YOUTUBE};`);
    expect(await response.text()).not.toContain('mock-token');
    const player = page.frameLocator(`iframe[title="${video}"]`);
    await expect(player.locator('body')).toHaveAttribute('data-heard', '6');
    await expect(page.getByTestId('watermark')).toContainText(student.studentNo);
    await look(page, info, 'lesson-video');

    // The student's own copy of the tute: made on request, then a real download from storage.
    // SeaweedFS answers with its own `inline`; R2 uses the header that the API signed. So do that here.
    await page.route(/\/tute-copies\//, async (route) => {
      const signed = new URL(route.request().url()).searchParams.get('response-content-disposition') ?? '';
      const real = await route.fetch();
      await route.fulfill({ response: real, headers: { ...real.headers(), 'content-disposition': signed } });
    });
    const download = page.waitForEvent('download', { timeout: 60_000 });
    await page.getByRole('button', { name: /Waves\.pdf/ }).click();
    const file = await download;
    expect(file.suggestedFilename()).toBe('Waves.pdf');
    const copy = await readFile(await file.path());
    expect(copy.subarray(0, 5).toString()).toBe('%PDF-');
    expect(copy.equals(pdf)).toBe(false); // the watermarked copy, not the teacher's file
    await expect(page.getByTestId('watermark')).toBeVisible(); // and the lesson is still open

    const saved = page.waitForResponse(
      (res) => res.url().endsWith('/progress') && res.request().postData() === '{"positionSec":30}',
    );
    // Not `click()`: phone emulation draws a frame of another origin at the wrong scale.
    await player.getByRole('button', { name: 'watch' }).dispatchEvent('click');
    await player.getByRole('button', { name: 'stop' }).dispatchEvent('click');
    expect((await saved).status()).toBe(200);

    await page.getByRole('button', { name: 'Full screen' }).click();
    await expect(page.getByRole('button', { name: 'Leave full screen' })).toBeVisible();
    await expect(page.getByTestId('watermark')).toBeInViewport();
    await page.getByRole('button', { name: 'Leave full screen' }).click();

    // Continue watching goes back to the same second.
    await page.goto(tenantUrl('kamalphysics', '/app'));
    const card = page.getByRole('region', { name: 'Continue watching' });
    await look(page, info, 'home');
    await card.getByRole('link', { name: new RegExp(video) }).click();
    await expect(page.locator(`iframe[title="${video}"]`)).toHaveAttribute('src', /[?&]t=30(&|$)/);
    const done = page.getByRole('button', { name: 'Mark as done' });
    await hydrated(done);
    await done.click();
    await expect(page.getByRole('button', { name: 'Done', exact: true })).toBeVisible();

    // The other lesson of the month: YouTube hears nothing before play.
    await lessonLink(free).click();
    const play = page.getByRole('button', { name: /Play video/ });
    await hydrated(play);
    await look(page, info, 'lesson-youtube');
    expect(youtube).toEqual([]);
    await play.click();
    await expect.poll(() => youtube.length).toBeGreaterThan(0);
    expect(youtube[0]).toContain(`${YOUTUBE}/embed/dQw4w9WgXcQ`);

    await page.goto(tenantUrl('kamalphysics', `/app/classes/${student.classId}`));
    await expect(lessonLink(video)).toContainText('Watched');
    await look(page, info, 'class-paid');

    health.expectClean();
    // Addresses that lead nowhere.
    expect((await page.goto(tenantUrl('kamalphysics', `/app/lessons/${randomUUID()}`)))?.status()).toBe(404);
    expect((await page.goto(tenantUrl('kamalphysics', '/app/lessons/nonsense')))?.status()).toBe(404);
    await page.goto(tenantUrl('kamalphysics', `/app/classes/${student.classId}?month=2001-01`));
    await expect(page).toHaveURL(tenantUrl('kamalphysics', `/app/classes/${student.classId}`));
  } finally {
    await reversePaymentsFor(staff, student.studentId, student.lineIds, 'Lesson journey cleanup').catch(() => 0);
    for (const id of made)
      expect((await pageApi(staff, 'DELETE', `/api/v1/admin/lessons/${id}`, {})).status).toBe(204);
    await context.close();
  }
});
