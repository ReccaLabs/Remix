import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { KAMAL, PASSWORD } from '../support/accounts';
import { loginStaffCached, loginStudentOnAnyDevice } from '../support/auth';
import { tenantUrl, VIDEO_PLAYER_ORIGIN } from '../support/env';
import { hydrated } from '../support/hydration';
import { addReadyVideo, attachTute, deleteLessons, servePlayer } from '../support/lessons';
import { look } from '../support/look';
import { colomboMonth, pageApi, payCash, prepareStudents, reversePaymentsFor } from '../support/money';
import { watchPageHealth } from '../support/page-health';
import { onePagePdf } from '../support/pdf';

const YOUTUBE = 'https://www.youtube-nocookie.com';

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
  await servePlayer(context);
  await context.route(/youtube|ytimg|google/, (route) => {
    youtube.push(route.request().url());
    return route.fulfill({ contentType: 'text/html', body: '<title>youtube</title>' });
  });
  const lessonLink = (title: string) => page.getByRole('link', { name: new RegExp(title) });

  try {
    await loginStaffCached(staff, 'kamalphysics', KAMAL.email, PASSWORD, KAMAL.seedPhone);
    await reversePaymentsFor(staff, student.studentId, student.lineIds, 'Lesson journey reset');
    const details = { classId: student.classId, month };
    const videoId = await addReadyVideo(staff, { ...details, title: video, notes: 'Read page 12.\nTry Q3 to Q8.' });
    made.push(videoId);
    const link = await pageApi<{ id: string }>(staff, 'POST', '/api/v1/admin/lessons/youtube', {
      ...details, title: free, url: 'https://youtu.be/dQw4w9WgXcQ',
    });
    expect(link.status, JSON.stringify(link.body)).toBe(201);
    made.push(link.body.id);

    // A tute on the video lesson, through real storage and the real check.
    const pdf = onePagePdf();
    await attachTute(staff, videoId, 'Waves.pdf', pdf);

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

    await payCash(staff, student);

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
    await deleteLessons(staff, made);
    await context.close();
  }
});
