import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { KAMAL, PASSWORD, royalStudent } from '../support/accounts';
import { loginStaffCached, loginStudentOnAnyDevice } from '../support/auth';
import { expectNoSeriousA11yViolations } from '../support/axe';
import { tenantUrl } from '../support/env';
import { addReadyVideo, attachTute, deleteLessons } from '../support/lessons';
import { colomboMonth, monthUnlocked, pageApi, payCash, prepareStudents, reversePaymentsFor } from '../support/money';
import { onePagePdf } from '../support/pdf';

/**
 * J-05, the money part (docs/plan/04-quality.md, ADR 0008 section 3): an unpaid student
 * sees the months as unpaid, the unlock rule says "locked" until the allocations cover the line,
 * paying one month unlocks exactly that month, a reversal locks it again, and the API refuses the
 * student every staff-only money action. Lessons are the next test; Zoom joins do not exist until
 * Phase 5, see the fixme below.
 */
test('J-05 FEE rule 2: unpaid months are locked, paying one unlocks only that month, a student cannot self-serve', async ({ browser, page }, info) => {
  const mobile = info.project.name === 'mobile-chrome';
  const months = [colomboMonth(0), colomboMonth(1)];
  const [student] = await prepareStudents({ from: mobile ? 1790 : 1760, count: 1, months });
  if (!student) throw new Error('No journey student');
  const [month0, month1] = months as [string, string];
  const studentContext = await browser.newContext({ ...info.project.use, extraHTTPHeaders: { 'x-forwarded-for': `10.30.0.${mobile ? 2 : 1}` } });
  const studentPage = await studentContext.newPage();
  try {
    await loginStaffCached(page, 'kamalphysics', KAMAL.email, PASSWORD, KAMAL.seedPhone);
    // A failed earlier attempt may have left a payment on these months: undo it through the public API.
    await reversePaymentsFor(page, student.studentId, student.lineIds, 'J-05 journey reset');
    expect(await monthUnlocked(student.studentId, student.classId, month0)).toBe(false);
    expect(await monthUnlocked(student.studentId, student.classId, month1)).toBe(false);

    // The student sees both months as unpaid, in words, and nothing to download yet.
    await loginStudentOnAnyDevice(studentPage, 'kamalphysics', student.phone.replace('+94', '0'), PASSWORD);
    await studentPage.goto(tenantUrl('kamalphysics', '/app/pay'));
    const open = studentPage.getByRole('region', { name: 'Open months' });
    await expect(open.getByRole('listitem')).toHaveCount(2);
    await expect(open.getByText(/^(Unpaid|Overdue)$/)).toHaveCount(2);
    await expect(open.getByText(student.className).first()).toBeVisible();
    await expectNoSeriousA11yViolations(studentPage);
    const mine = await pageApi<{ openLines: { id: string; paid: boolean }[]; payments: unknown[] }>(studentPage, 'GET', '/api/v1/me/fees');
    expect(mine.status).toBe(200);
    expect(mine.body.openLines.map((l) => l.id).sort()).toEqual([...student.lineIds].sort());
    expect(mine.body.openLines.every((l) => !l.paid)).toBe(true);

    // The API refuses a student every staff-only money action (deny by default).
    const refusals = [
      await pageApi(studentPage, 'POST', '/api/v1/admin/payments/cash', { studentId: student.studentId, lineIds: student.lineIds, cashReceivedCents: student.feeCents * 2, idempotencyKey: randomUUID() }),
      await pageApi(studentPage, 'POST', '/api/v1/admin/payments/manual', { studentId: student.studentId, lineIds: student.lineIds, kind: 'other', reference: 'J05-REF', receivedOn: month0, idempotencyKey: randomUUID() }),
      await pageApi(studentPage, 'POST', `/api/v1/admin/slips/${randomUUID()}/approve`, {}),
      await pageApi(studentPage, 'GET', '/api/v1/admin/invoices'),
      await pageApi(studentPage, 'GET', `/api/v1/admin/students/${student.studentId}/fees`),
      await pageApi(studentPage, 'POST', `/api/v1/admin/payments/${randomUUID()}/reverse`, { reason: 'Not allowed' }),
    ];
    expect(refusals.map((r) => r.status)).toEqual([403, 403, 403, 403, 403, 403]);
    // Another student's receipt is not reachable either.
    const payments = await pageApi<{ items: { studentId: string; receiptId: string | null }[] }>(page, 'GET', '/api/v1/admin/payments?pageSize=100');
    const other = payments.body.items.find((p) => p.receiptId && p.studentId !== student.studentId);
    expect(other, 'the dev seed has a payment with a receipt').toBeTruthy();
    expect([403, 404]).toContain((await pageApi(studentPage, 'GET', `/api/v1/receipts/${other!.receiptId}/pdf`)).status);

    // The cashier pays month 1 only: exactly that month unlocks, the other stays locked.
    const paid = await pageApi<{ id: string }>(page, 'POST', '/api/v1/admin/payments/cash', { studentId: student.studentId, lineIds: [student.lineIds[0]], cashReceivedCents: student.feeCents, idempotencyKey: randomUUID() });
    expect(paid.status).toBe(200);
    expect(await monthUnlocked(student.studentId, student.classId, month0)).toBe(true);
    expect(await monthUnlocked(student.studentId, student.classId, month1)).toBe(false);
    await studentPage.reload();
    await expect(open.getByRole('listitem')).toHaveCount(1);
    await expect(open.getByText(/^(Unpaid|Overdue)$/)).toHaveCount(1);
    await expect(studentPage.getByRole('heading', { name: 'Payment history' })).toBeVisible();

    // Reversing the payment locks the month again.
    expect(await reversePaymentsFor(page, student.studentId, student.lineIds, 'J-05 journey cleanup')).toBe(1);
    expect(await monthUnlocked(student.studentId, student.classId, month0)).toBe(false);
    await studentPage.reload();
    await expect(open.getByRole('listitem')).toHaveCount(2);
  } finally {
    // Best effort: leave the months unpaid for the next run whatever happened above.
    await reversePaymentsFor(page, student.studentId, student.lineIds, 'J-05 journey cleanup').catch(() => 0);
    await studentContext.close();
  }
});

/**
 * J-05, the lesson part (ADR 0010 section 2), at API level. The three things that give a student
 * something (a playback pass, a tute link, a saved position) run one access check, so they must
 * answer alike: 403 PAYMENT_REQUIRED for a locked month of their own class, 404 where the lesson is
 * none of their business, 401 without a session. Every answer is checked for leaked ids and links.
 */
test('J-05 LES-04/06/09: a locked lesson gives no playback pass, tute link or progress until the month is paid, and again after a reversal', async ({ browser, page: staff }, info) => {
  test.slow();
  const mobile = info.project.name === 'mobile-chrome';
  const month = colomboMonth(0);
  const [student] = await prepareStudents({ from: mobile ? 2030 : 2000, count: 1, months: [month] });
  if (!student) throw new Error('No journey student');
  const made: string[] = [];
  const open = async (n: number) => {
    const context = await browser.newContext({ ...info.project.use, extraHTTPHeaders: { 'x-forwarded-for': `10.43.${n}.${mobile ? 2 : 1}` } });
    return context.newPage();
  };
  const mine = await open(0);
  const elsewhere = await open(1);
  const visitor = await open(2);
  try {
    await loginStaffCached(staff, 'kamalphysics', KAMAL.email, PASSWORD, KAMAL.seedPhone);
    await reversePaymentsFor(staff, student.studentId, student.lineIds, 'J-05 lesson reset');
    const lessonId = await addReadyVideo(staff, { classId: student.classId, month, title: `J05 ${Date.now()}`, notes: 'Secret notes' });
    made.push(lessonId);
    await attachTute(staff, lessonId, 'Locked.pdf', onePagePdf());

    const lesson = `/api/v1/me/lessons/${lessonId}`;
    type Answer = { status: number; body: { code?: string } };
    /** The three requests, by name, as `status code`. */
    const ask = async (who: Page) => {
      const answers: Record<string, Answer> = {
        playback: await pageApi(who, 'POST', `${lesson}/playback`, {}),
        tute: await pageApi(who, 'POST', `${lesson}/tute`, {}),
        progress: await pageApi(who, 'PUT', `${lesson}/progress`, { positionSec: 42 }),
      };
      return answers;
    };
    const expectRefused = async (who: Page, status: number, code: string) => {
      const answers = await ask(who);
      for (const [name, { status: got, body }] of Object.entries(answers)) {
        expect({ name, status: got, code: body.code }).toEqual({ name, status, code });
        expect(JSON.stringify(body), name).not.toMatch(/token=|X-Amz|Secret|Locked\.pdf/i);
      }
    };

    await loginStudentOnAnyDevice(mine, 'kamalphysics', student.phone.replace('+94', '0'), PASSWORD);
    await loginStudentOnAnyDevice(elsewhere, 'royalscience', royalStudent(1, info.project.name), PASSWORD);
    await visitor.goto(tenantUrl('kamalphysics', '/login'));

    // Not paid.
    expect(await monthUnlocked(student.studentId, student.classId, month)).toBe(false);
    await expectRefused(mine, 403, 'PAYMENT_REQUIRED');
    // Another institute does not know the lesson; a visitor is not asked about it.
    await expectRefused(elsewhere, 404, 'NOT_FOUND');
    await expectRefused(visitor, 401, 'UNAUTHENTICATED');

    // Paid: all three work, and the refused position was not kept.
    await payCash(staff, student);
    const opened = await pageApi<{ progress: unknown }>(mine, 'GET', lesson);
    expect(opened).toMatchObject({ status: 200, body: { progress: null } });
    const pass = await pageApi<{ url: string; watermark: string }>(mine, 'POST', `${lesson}/playback`, {});
    expect(pass.status).toBe(200);
    expect(pass.body.url).toMatch(/[?&]token=/);
    expect(pass.body.watermark).toContain(student.studentNo);
    // The copy is made on request, so the first answers may be "preparing".
    const tute = () => pageApi<{ state: string; url?: string }>(mine, 'POST', `${lesson}/tute`, {});
    await expect.poll(async () => (await tute()).body.state, { timeout: 30_000 }).toBe('ready');
    const file = await fetch((await tute()).body.url!);
    expect(Buffer.from(await file.arrayBuffer()).subarray(0, 5).toString()).toBe('%PDF-');
    const saved = await pageApi(mine, 'PUT', `${lesson}/progress`, { positionSec: 42 });
    expect(saved).toMatchObject({ status: 200, body: { positionSec: 42 } });

    // Payment changes nothing for the other two.
    await expectRefused(elsewhere, 404, 'NOT_FOUND');
    await expectRefused(visitor, 401, 'UNAUTHENTICATED');

    // Reversed: refused at the next request, although the copy of the tute exists by now.
    expect(await reversePaymentsFor(staff, student.studentId, student.lineIds, 'J-05 lesson reversal')).toBe(1);
    await expectRefused(mine, 403, 'PAYMENT_REQUIRED');
    expect(await pageApi(mine, 'GET', '/api/v1/me/continue-watching')).toEqual({ status: 200, body: { item: null } });
  } finally {
    await reversePaymentsFor(staff, student.studentId, student.lineIds, 'J-05 lesson cleanup').catch(() => 0);
    await deleteLessons(staff, made);
    for (const page of [mine, elsewhere, visitor]) await page.context().close();
  }
});

// Phase 5 (LIV): an unpaid student must also get no Zoom join URL. The endpoint does not exist yet;
// enable this when it lands: 403 for the locked month, 200 after payment, 403 after a reversal.
test.fixme('J-05 (Phase 5): an unpaid student cannot fetch a Zoom join URL', async () => {
  // Intentionally empty until live classes ship.
});
