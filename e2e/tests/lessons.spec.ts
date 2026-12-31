import { expect, test, type Page, type Route } from '@playwright/test';
import { KAMAL, PASSWORD } from '../support/accounts';
import { loginStaffCached, scopeClientIp } from '../support/auth';
import { expectNoSeriousA11yViolations } from '../support/axe';
import { tenantUrl, VIDEO_UPLOAD_ORIGIN } from '../support/env';
import { hydrated } from '../support/hydration';
import { pageApi } from '../support/money';
import { watchPageHealth } from '../support/page-health';

const CLASS = '2027 A/L Physics Theory';
const MB = 1024 * 1024;

/** The smallest PDF a reader accepts: one empty page. */
function onePagePdf(): Buffer {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>',
  ];
  let body = '%PDF-1.4\n';
  const offsets = objects.map((object, i) => {
    const at = body.length;
    body += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return String(at).padStart(10, '0');
  });
  const xref = body.length;
  body += `xref\n0 4\n0000000000 65535 f \n${offsets.map((o) => `${o} 00000 n \n`).join('')}`;
  return Buffer.from(`${body}trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`, 'latin1');
}

/** Answers as the video service would (TUS). The first piece fails, the last waits for `release`. */
async function fakeVideoService(page: Page) {
  let received = 0;
  let size = 0;
  let failures = 0;
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const signed: boolean[] = [];
  const cors = {
    'access-control-allow-origin': '*',
    'access-control-expose-headers': 'Location, Upload-Offset, Upload-Length',
  };
  await page.context().route(`${VIDEO_UPLOAD_ORIGIN}/**`, async (route: Route) => {
    const request = route.request();
    const headers = request.headers();
    signed.push('authorizationsignature' in headers);
    if (request.method() === 'POST') {
      size = Number(headers['upload-length']);
      return route.fulfill({ status: 201, headers: { ...cors, location: `${VIDEO_UPLOAD_ORIGIN}/tus/1` } });
    }
    if (request.method() === 'HEAD')
      return route.fulfill({
        status: 200,
        headers: { ...cors, 'upload-offset': String(received), 'upload-length': String(size) },
      });
    if (failures++ === 0) return route.abort('connectionreset');
    received += Number(headers['content-length'] ?? request.postDataBuffer()?.length ?? 0) || size - received;
    if (received >= size) await held;
    return route.fulfill({ status: 204, headers: { ...cors, 'upload-offset': String(received) } });
  });
  return { release, signed, done: () => size > 0 && received >= size };
}

interface ListedLesson {
  id: string;
  title: string;
  status: string;
  tute: { status: string } | null;
}
const listed = async (page: Page, stamp: string) =>
  (await pageApi<{ items: ListedLesson[] }>(page, 'GET', `/api/v1/admin/lessons?q=${stamp}`)).body.items;

/** The list entry of a lesson: a table row on a computer, a card on a phone. */
const entry = (page: Page, mobile: boolean, title: string) =>
  mobile
    ? page.getByRole('button', { name: new RegExp(title) })
    : page.getByRole('row', { name: new RegExp(title) });

test('LES-01..05: a teacher adds a video with a PDF and a YouTube link, goes on working, edits and deletes', async ({
  browser,
}, info) => {
  test.slow();
  const mobile = info.project.name === 'mobile-chrome';
  // Not `extraHTTPHeaders`: a header on the storage PUT would add it to the CORS preflight.
  const context = await browser.newContext({ ...info.project.use, extraHTTPHeaders: {} });
  await scopeClientIp(context, tenantUrl('kamalphysics', '/'), `10.41.0.${mobile ? 2 : 1}`);
  const page = await context.newPage();
  // The lost connection below is on purpose.
  const health = await watchPageHealth(page, { ignore: [/ERR_CONNECTION_RESET/] });
  const stamp = `J${Date.now()}`;
  const video = `${stamp} Doppler`;
  const youtube = `${stamp} Intro`;
  try {
    await loginStaffCached(page, 'kamalphysics', KAMAL.email, PASSWORD, KAMAL.seedPhone);
    const service = await fakeVideoService(page);

    // By the menu, not by address: the upload must work under the first page's policy.
    if (mobile) await page.getByRole('link', { name: 'More', exact: true }).click();
    await page.getByRole('link', { name: /^Lessons/ }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Lessons' })).toBeVisible();

    const add = page.getByRole('button', { name: 'Add lesson' });
    await hydrated(add);
    await add.click();
    const drawer = page.getByRole('dialog', { name: 'Add lesson' });
    await drawer.getByLabel('Class').selectOption({ label: CLASS });
    await drawer.getByLabel('Title').fill(video);
    await drawer.getByLabel('Video file').setInputFiles({ name: 'doppler.mp4', mimeType: 'video/mp4', buffer: Buffer.alloc(MB) });
    await drawer.getByLabel(/Attach a tute/).setInputFiles({ name: 'Sound.pdf', mimeType: 'application/pdf', buffer: onePagePdf() });
    await expectNoSeriousA11yViolations(page);
    await page.screenshot({ path: info.outputPath('add.png') });
    await drawer.getByRole('button', { name: 'Save and upload' }).click();
    await expect(drawer.getByText(`“${video}” is saved.`)).toBeVisible();
    await page.screenshot({ path: info.outputPath('started.png') });
    await drawer.getByRole('button', { name: 'Close' }).click();

    // The upload survives a lost connection and moving to another page.
    const tray = page.getByRole('complementary', { name: 'Uploads' });
    await page.getByRole('link', { name: 'Classes', exact: true }).filter({ visible: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Classes' })).toBeVisible();
    if (mobile) await tray.getByText('2 uploads').click(); // starts closed on a phone
    await expect(tray.getByRole('progressbar', { name: `${video}: doppler.mp4` })).toBeVisible();
    await expectNoSeriousA11yViolations(page);
    await page.screenshot({ path: info.outputPath('tray.png') });
    await expect.poll(service.done).toBe(true);
    service.release();
    await expect(tray.getByRole('progressbar')).toHaveCount(0);
    expect(service.signed.length).toBeGreaterThan(2);
    expect(service.signed.every(Boolean)).toBe(true);
    // The PDF went to real storage and through the real check.
    await expect
      .poll(async () => (await listed(page, stamp))[0]?.tute?.status, { timeout: 30_000 })
      .toBe('ready');

    await page.goto(tenantUrl('kamalphysics', `/admin/lessons?q=${stamp}`));
    await hydrated(add);
    await add.click();
    await drawer.getByText('YouTube link', { exact: true }).click();
    await expect(drawer.getByText(/YouTube videos are not protected/)).toBeVisible();
    await drawer.getByLabel('Class').selectOption({ label: CLASS });
    await drawer.getByLabel('Title').fill(youtube);
    await drawer.getByRole('textbox', { name: 'YouTube link' }).fill('https://youtu.be/dQw4w9WgXcQ');
    await drawer.getByRole('button', { name: 'Save lesson' }).click();
    await expect(entry(page, mobile, youtube)).toContainText('Ready');

    for (const width of mobile ? [390] : [768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({ path: info.outputPath(`list-${width}.png`) });
      await expectNoSeriousA11yViolations(page);
    }

    // Kinds narrow the list through the address.
    await page.getByRole('link', { name: 'YouTube', exact: true }).click();
    await expect(page).toHaveURL(/source=youtube/);
    await expect(entry(page, mobile, video)).toHaveCount(0);
    await entry(page, mobile, youtube).click();
    const editor = page.getByRole('dialog', { name: 'Lesson' });
    await editor.getByLabel('Title').fill(`${youtube} 2`);
    await editor.getByRole('button', { name: 'Save changes' }).click();
    await expect(entry(page, mobile, `${youtube} 2`)).toBeVisible();

    await page.goto(tenantUrl('kamalphysics', `/admin/lessons?q=${stamp}`));
    await hydrated(add);
    await entry(page, mobile, video).click();
    await expect(editor.getByText('Sound.pdf', { exact: true })).toBeVisible();
    await expectNoSeriousA11yViolations(page);
    await page.screenshot({ path: info.outputPath('edit.png') });
    await editor.getByRole('button', { name: 'Delete lesson' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete lesson' }).click();
    await expect(entry(page, mobile, video)).toHaveCount(0);
    health.expectClean();
  } finally {
    for (const { id } of await listed(page, stamp).catch(() => []))
      // With a body, because the API only takes JSON requests (CSRF guard).
      expect((await pageApi(page, 'DELETE', `/api/v1/admin/lessons/${id}`, {})).status).toBe(204);
    await context.close();
  }
});
