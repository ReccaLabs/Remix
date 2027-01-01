import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { KAMAL, PASSWORD } from '../support/accounts';
import { loginStaffCached, loginStudentOnAnyDevice, scopeClientIp } from '../support/auth';
import { tenantUrl } from '../support/env';
import { hydrated } from '../support/hydration';
import {
  addPdfLesson,
  addReadyVideo,
  attachTute,
  deleteLessons,
  fakeVideoService,
  lessonEntry,
  listedLessons,
  servePlayer,
} from '../support/lessons';
import { look } from '../support/look';
import { colomboMonth, pageApi, payCash, prepareStudents, reversePaymentsFor } from '../support/money';
import { watchPageHealth } from '../support/page-health';
import { onePagePdf } from '../support/pdf';

/**
 * The smallest phones we support, 360 px wide (phone project only): every student page and every
 * admin Lessons screen. `look` checks that nothing sticks out sideways, that touch targets are at
 * least 44 px and that axe is clean, and leaves a picture of each in `test-results/`.
 */
const WIDTH = [360] as const;
const VIEWPORT = { width: 360, height: 800 };
/** Teachers write long titles; a word that does not fit must break, not push the page wider. */
const LONG = 'Electromagnetic induction: Faraday-Lenz-and-Fleming-right-hand-rule-past-paper-questions';
const YOUTUBE = 'https://youtu.be/dQw4w9WgXcQ';

test('360 px: every student page', async ({ browser, page: staff }, info) => {
  test.setTimeout(180_000);
  // Oldest first: paid, paid without lessons, not paid, paid.
  const months = [colomboMonth(-3), colomboMonth(-2), colomboMonth(-1), colomboMonth(0)];
  const [first, empty, locked, current] = months as [string, string, string, string];
  const [student] = await prepareStudents({ from: 2120, count: 1, months });
  if (!student) throw new Error('No journey student');
  const stamp = `P${Date.now()}`;
  const made: string[] = [];
  const context = await browser.newContext({
    ...info.project.use,
    viewport: VIEWPORT,
    extraHTTPHeaders: { 'x-forwarded-for': '10.45.0.1' },
  });
  await servePlayer(context);
  const page = await context.newPage();
  // The checkouts of the two PayHere return pages below do not exist.
  const health = await watchPageHealth(page, { ignore: [/auth\/student\/login/, /404 .*payments\/checkout/] });
  const visit = async (name: string, path: string, landmark: string | RegExp, level = 1) => {
    await page.goto(tenantUrl('kamalphysics', path));
    await expect(page.getByRole('heading', { level, name: landmark }).first()).toBeAttached();
    await look(page, info, name, WIDTH);
  };
  const youtube = async (classId: string, title: string) => {
    const res = await pageApi<{ id: string }>(staff, 'POST', '/api/v1/admin/lessons/youtube', {
      classId, month: current, title, notes: 'Watch this before the first class.', url: YOUTUBE,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    made.push(res.body.id);
    return res.body.id;
  };

  try {
    await loginStaffCached(staff, 'kamalphysics', KAMAL.email, PASSWORD, KAMAL.seedPhone);
    await reversePaymentsFor(staff, student.studentId, student.lineIds, '360 px reset');
    await payCash(staff, student, student.lineIds.filter((_, i) => months[i] !== locked));

    await visit('login', '/login', /./);
    for (const flow of ['forgot', 'first', 'unlock']) await visit(`login-${flow}`, `/login/${flow}`, /./);
    await loginStudentOnAnyDevice(page, 'kamalphysics', student.phone.replace('+94', '0'), PASSWORD);

    const { classId } = student;
    const videoId = await addReadyVideo(staff, { classId, month: current, title: `${stamp} ${LONG}`, notes: `Read page 12.\n${LONG}` });
    made.push(videoId);
    await attachTute(staff, videoId, `${LONG}.pdf`, onePagePdf());
    const freeId = await youtube(classId, `${stamp} How to study`);
    const pdfId = await addPdfLesson(staff, { classId, month: current, title: `${stamp} Tute 07 · Waves`, access: 'paid' }, 'Waves.pdf', onePagePdf());
    made.push(pdfId);
    made.push(await addReadyVideo(staff, { classId, month: first, title: `${stamp} First lesson` }));
    const lockedId = await addReadyVideo(staff, { classId, month: locked, title: `${stamp} ${LONG}` });
    made.push(lockedId);
    const started = await pageApi(page, 'PUT', `/api/v1/me/lessons/${videoId}/progress`, { positionSec: 30 });
    expect(started.status).toBe(200);

    await visit('home', '/app', /./);
    await expect(page.getByRole('region', { name: 'Continue watching' })).toBeVisible();
    await visit('classes', '/app/classes', /./);
    await visit('live', '/app/live', /./);
    await visit('me', '/app/me', /./);
    await visit('pay', '/app/pay', /./);
    await visit('pay-return', `/app/pay/return?checkout=${randomUUID()}`, /./);
    await visit('pay-cancel', `/app/pay/cancel?checkout=${randomUUID()}`, /./);

    // A class with several months: the chosen one is in view, the others are reached by scrolling.
    const address = `/app/classes/${classId}`;
    const tabs = page.getByRole('navigation', { name: 'Months' }).getByRole('link');
    const chosen = page.getByRole('navigation', { name: 'Months' }).locator('[aria-current=page]');
    await visit('class-months', address, student.className);
    await expect(tabs).toHaveCount(months.length);
    await expect(chosen).toBeInViewport({ ratio: 1 });
    await visit('class-locked', `${address}?month=${locked.slice(0, 7)}`, student.className);
    await expect(chosen).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('link', { name: /^Pay LKR .* to unlock/ })).toBeVisible();
    await visit('class-empty', `${address}?month=${empty.slice(0, 7)}`, student.className);
    await tabs.first().click();
    await expect(page.getByRole('link', { name: new RegExp(`${stamp} First lesson`) })).toBeVisible();
    await expect(chosen).toBeInViewport({ ratio: 1 });
    await look(page, info, 'class-first-month', WIDTH);

    await visit('lesson-video', `/app/lessons/${videoId}`, new RegExp(stamp));
    await expect(page.getByTestId('watermark')).toBeVisible();
    await page.getByRole('button', { name: 'Full screen' }).click();
    await expect(page.getByRole('button', { name: 'Leave full screen' })).toBeVisible();
    await page.screenshot({ path: info.outputPath('lesson-video-full-screen.png') });
    await page.getByRole('button', { name: 'Leave full screen' }).click();
    await visit('lesson-youtube', `/app/lessons/${freeId}`, new RegExp(stamp));
    await visit('lesson-pdf', `/app/lessons/${pdfId}`, new RegExp(stamp));
    await visit('lesson-locked', `/app/lessons/${lockedId}`, 'This lesson is locked');

    // "Join this class": a free lesson of a class this student is not in.
    const own = await pageApi<{ items: { id: string }[] }>(page, 'GET', '/api/v1/me/classes');
    const all = await pageApi<{ items: { id: string; name: string }[] }>(staff, 'GET', '/api/v1/admin/classes');
    const other = all.body.items.find((c) => !own.body.items.some((o) => o.id === c.id));
    if (!other) throw new Error('The student is in every class');
    const previewId = await youtube(other.id, `${stamp} Free preview`);
    await visit('lesson-join', `/app/lessons/${previewId}`, new RegExp(stamp));
    const join = page.getByRole('region', { name: 'Full lessons are for enrolled students' });
    await expect(join).toContainText(other.name);
    await expect(join).toContainText('To join this class, ask Kamal Physics.');

    health.expectClean();
    await visit('not-found', `/app/lessons/${randomUUID()}`, /./);
  } finally {
    await reversePaymentsFor(staff, student.studentId, student.lineIds, '360 px cleanup').catch(() => 0);
    await deleteLessons(staff, made);
    await context.close();
  }
});

test('360 px: every admin Lessons screen', async ({ browser }, info) => {
  test.setTimeout(180_000);
  const context = await browser.newContext({ ...info.project.use, viewport: VIEWPORT, extraHTTPHeaders: {} });
  await scopeClientIp(context, tenantUrl('kamalphysics', '/'), '10.45.0.2');
  const page = await context.newPage();
  const health = await watchPageHealth(page);
  const stamp = `Q${Date.now()}`;
  const title = `${stamp} ${LONG}`;
  const month = colomboMonth(0);
  const list = `/admin/lessons?q=${stamp}`;
  const add = page.getByRole('button', { name: 'Add lesson' });
  const drawer = page.getByRole('dialog', { name: 'Add lesson' });
  const editor = page.getByRole('dialog', { name: 'Lesson', exact: true });
  const entry = (name: string) => lessonEntry(page, true, name);
  const visit = async (path: string) => {
    await page.goto(tenantUrl('kamalphysics', path));
    await hydrated(add);
  };
  const edit = async (name: string) => {
    await visit(list);
    await entry(name).click();
    await expect(editor).toBeVisible();
  };

  try {
    await loginStaffCached(page, 'kamalphysics', KAMAL.email, PASSWORD, KAMAL.seedPhone);
    const service = await fakeVideoService(page, { hold: true });
    const classes = await pageApi<{ items: { id: string; name: string }[] }>(page, 'GET', '/api/v1/admin/classes');
    const [cls] = classes.body.items;
    if (!cls) throw new Error('No class');

    await visit(list);
    await expect(page.getByText('No lessons match').filter({ visible: true })).toBeVisible();
    await look(page, info, 'list-empty', WIDTH);

    // The form: each kind, its mistakes, and the upload that follows.
    await add.click();
    await look(page, info, 'add-video', WIDTH);
    await drawer.getByText('YouTube link', { exact: true }).click();
    await look(page, info, 'add-youtube', WIDTH);
    await drawer.getByText('PDF', { exact: true }).click();
    await look(page, info, 'add-pdf', WIDTH);
    await drawer.getByText('Upload video', { exact: true }).click();
    await drawer.getByRole('button', { name: 'Save and upload' }).click();
    await expect(drawer.getByText('Choose a video file.')).toBeVisible();
    await look(page, info, 'add-mistakes', WIDTH);
    await drawer.getByLabel('Class').selectOption({ label: cls.name });
    await drawer.getByLabel('Title').fill(title);
    await drawer.getByLabel('Video file').setInputFiles({ name: `${LONG}.mp4`, mimeType: 'video/mp4', buffer: Buffer.alloc(1024) });
    await drawer.getByLabel(/Attach a tute/).setInputFiles({ name: `${LONG}.pdf`, mimeType: 'application/pdf', buffer: onePagePdf() });
    await look(page, info, 'add-filled', WIDTH);
    await drawer.getByRole('button', { name: 'Save and upload' }).click();
    await expect(drawer.getByText(`“${title}” is saved.`)).toBeVisible();
    await look(page, info, 'add-started', WIDTH);
    await drawer.getByRole('button', { name: 'Close' }).click();
    const tray = page.getByRole('complementary', { name: 'Uploads' });
    await look(page, info, 'tray-closed', WIDTH);
    await tray.getByText('2 uploads').click();
    await look(page, info, 'tray-open', WIDTH);
    service.release();
    await expect(entry(stamp)).toContainText('Processing');
    await look(page, info, 'list-processing', WIDTH);

    // The lesson panel in each state.
    await edit(stamp);
    await expect(editor.getByRole('button', { name: 'Check again' })).toBeVisible();
    await look(page, info, 'edit-processing', WIDTH);
    await editor.getByRole('button', { name: 'Check again' }).click();
    await expect(editor.getByText('Students can open this lesson.')).toBeVisible();
    await expect
      .poll(async () => (await listedLessons(page, stamp))[0]?.tute?.status, { timeout: 30_000 })
      .toBe('ready');
    await edit(stamp);
    await look(page, info, 'edit-ready', WIDTH);
    await editor.getByRole('button', { name: 'Delete lesson' }).click();
    await expect(page.getByRole('alertdialog')).toBeVisible();
    await look(page, info, 'delete', WIDTH);

    const free = await pageApi(page, 'POST', '/api/v1/admin/lessons/youtube', { classId: cls.id, month, title: `${stamp} Intro`, url: YOUTUBE });
    expect(free.status).toBe(201);
    await addPdfLesson(page, { classId: cls.id, month, title: `${stamp} Tute 07`, access: 'paid' }, 'Waves.pdf', onePagePdf());
    await edit(`${stamp} Intro`);
    await look(page, info, 'edit-youtube', WIDTH);
    await edit(`${stamp} Tute 07`);
    await look(page, info, 'edit-pdf', WIDTH);

    await visit('/admin/lessons');
    await look(page, info, 'list', WIDTH);
    await page.goto(tenantUrl('kamalphysics', `/admin/classes/${cls.id}?tab=lessons`));
    await expect(page.getByRole('heading', { level: 1, name: cls.name })).toBeVisible();
    await look(page, info, 'class-tab', WIDTH);
    health.expectClean();
  } finally {
    await deleteLessons(page, (await listedLessons(page, stamp).catch(() => [])).map((l) => l.id));
    await context.close();
  }
});
