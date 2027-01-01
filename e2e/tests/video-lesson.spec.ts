import { expect, test } from '@playwright/test';
import { KAMAL, PASSWORD } from '../support/accounts';
import { loginStaffCached, loginStudentOnAnyDevice, scopeClientIp } from '../support/auth';
import { tenantUrl } from '../support/env';
import { hydrated } from '../support/hydration';
import { deleteLessons, fakeVideoService, lessonEntry, listedLessons, servePlayer, videoWebhook } from '../support/lessons';
import { colomboMonth, payCash, prepareStudents, reversePaymentsFor } from '../support/money';
import { watchPageHealth } from '../support/page-health';

const MB = 1024 * 1024;

/**
 * J-06 (docs/plan/04-quality.md): the teacher uploads a video -> Processing -> Ready -> a paid
 * student watches it with the watermark, leaves, and comes back to the same second. The video
 * service is the mock: only its upload host and player are answered by the test. What makes the
 * lesson ready is its signed webhook, as at Bunny.
 */
test('J-06 LES-02/06/09: upload, Processing, Ready by webhook, a paid student watches with the watermark and resumes', async ({
  browser,
}, info) => {
  test.slow();
  const mobile = info.project.name === 'mobile-chrome';
  const month = colomboMonth(0);
  const [student] = await prepareStudents({ from: mobile ? 2090 : 2060, count: 1, months: [month] });
  if (!student) throw new Error('No journey student');
  const stamp = `V${Date.now()}`;
  const title = `${stamp} Doppler effect`;

  // Not `extraHTTPHeaders` for the teacher: see `scopeClientIp`.
  const teacherContext = await browser.newContext({ ...info.project.use, extraHTTPHeaders: {} });
  await scopeClientIp(teacherContext, tenantUrl('kamalphysics', '/'), `10.44.0.${mobile ? 2 : 1}`);
  const teacher = await teacherContext.newPage();
  const studentContext = await browser.newContext({
    ...info.project.use,
    extraHTTPHeaders: { 'x-forwarded-for': `10.44.1.${mobile ? 2 : 1}` },
  });
  const page = await studentContext.newPage();
  await servePlayer(studentContext);
  const teacherHealth = await watchPageHealth(teacher);
  // A repeated run meets the device limit at login, which answers 403 on purpose.
  const health = await watchPageHealth(page, { ignore: [/auth\/student\/login/] });
  const classPage = tenantUrl('kamalphysics', `/app/classes/${student.classId}`);

  try {
    await loginStaffCached(teacher, 'kamalphysics', KAMAL.email, PASSWORD, KAMAL.seedPhone);
    await reversePaymentsFor(teacher, student.studentId, student.lineIds, 'J-06 reset');
    await payCash(teacher, student);
    await loginStudentOnAnyDevice(page, 'kamalphysics', student.phone.replace('+94', '0'), PASSWORD);

    // The teacher uploads it on the admin screen.
    const service = await fakeVideoService(teacher);
    await teacher.goto(tenantUrl('kamalphysics', `/admin/lessons?q=${stamp}`));
    const add = teacher.getByRole('button', { name: 'Add lesson' });
    await hydrated(add);
    await add.click();
    const drawer = teacher.getByRole('dialog', { name: 'Add lesson' });
    await drawer.getByLabel('Class').selectOption({ label: student.className });
    await drawer.getByLabel('Title').fill(title);
    await drawer.getByLabel('Video file').setInputFiles({ name: 'doppler.mp4', mimeType: 'video/mp4', buffer: Buffer.alloc(MB) });
    await drawer.getByRole('button', { name: 'Save and upload' }).click();
    await expect(drawer.getByText(`“${title}” is saved.`)).toBeVisible();
    await drawer.getByRole('button', { name: 'Close' }).click();

    // It arrived and is being encoded. Students do not see it yet.
    const entry = lessonEntry(teacher, mobile, title);
    await expect(entry).toContainText('Processing');
    expect(service.signed.every(Boolean)).toBe(true);
    const [videoId, ...others] = service.videoIds();
    if (!videoId || others.length > 0) throw new Error('Expected one uploaded video');
    await page.goto(classPage);
    await expect(page.getByRole('heading', { level: 1, name: student.className })).toBeVisible();
    await expect(page.getByText(title)).toHaveCount(0);

    // A webhook with a wrong signature changes nothing; the provider's own makes it ready. The open
    // list looks again by itself, so nobody reloads the page.
    expect(await videoWebhook(videoId, 'not-the-key')).toBe(401);
    expect((await listedLessons(teacher, stamp)).map((l) => l.status)).toEqual(['processing']);
    expect(await videoWebhook(videoId)).toBe(200);
    await expect(entry).toContainText('Ready', { timeout: 40_000 });
    teacherHealth.expectClean();

    // The student opens it from the class page and watches half a minute.
    await page.reload();
    await page.getByRole('link', { name: new RegExp(title) }).click();
    const frame = page.locator(`iframe[title="${title}"]`);
    const player = page.frameLocator(`iframe[title="${title}"]`);
    await expect(player.locator('body')).toHaveAttribute('data-heard', '6');
    await expect(player.locator('body')).toHaveAttribute('data-start', ''); // from the beginning
    const watermark = page.getByTestId('watermark');
    await expect(watermark).toContainText(`${student.studentNo} · 0${student.phone.slice(3, 5)} xxx ${student.phone.slice(-4)}`);
    await expect(watermark).toBeInViewport();
    const saved = page.waitForResponse(
      (res) => res.url().endsWith('/progress') && res.request().postData() === '{"positionSec":30}',
    );
    // Not `click()`: phone emulation draws a frame of another origin at the wrong scale.
    await player.getByRole('button', { name: 'watch' }).dispatchEvent('click');
    await player.getByRole('button', { name: 'stop' }).dispatchEvent('click');
    expect((await saved).status()).toBe(200);

    // Away, and back from the class page: the same second, still with the watermark.
    await page.goto(tenantUrl('kamalphysics', '/app'));
    await page.goto(classPage);
    await page.getByRole('link', { name: new RegExp(title) }).click();
    await expect(frame).toHaveAttribute('src', /[?&]t=30(&|$)/);
    await expect(player.locator('body')).toHaveAttribute('data-start', '30');
    await expect(watermark).toBeInViewport();
    health.expectClean();

    // The teacher sees one viewer.
    await teacher.goto(tenantUrl('kamalphysics', `/admin/lessons?q=${stamp}`));
    await expect(entry).toContainText(mobile ? '1 view' : 'Ready');
  } finally {
    await reversePaymentsFor(teacher, student.studentId, student.lineIds, 'J-06 cleanup').catch(() => 0);
    await deleteLessons(teacher, (await listedLessons(teacher, stamp).catch(() => [])).map((l) => l.id));
    await teacherContext.close();
    await studentContext.close();
  }
});
