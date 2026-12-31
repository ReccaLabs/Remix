import { createHash, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { checkoutStatusSchema } from '@remix/types/api';
import { schema } from '../../packages/db/src';
import { KAMAL, PASSWORD } from '../support/accounts';
import { loginStaffCached, loginStudentOnAnyDevice } from '../support/auth';
import { expectNoSeriousA11yViolations } from '../support/axe';
import { API_PORT, tenantUrl } from '../support/env';
import { hydrated } from '../support/hydration';
import { colomboMonth, monthUnlocked, pageApi, prepareStudents, reversePaymentsFor, withKamal } from '../support/money';

// Fictional credentials: no request is sent to PayHere and no card is charged.
const MERCHANT = '1211149';
const SECRET = 'e2e-only-payhere-merchant-secret';
const GATEWAY = 'https://sandbox.payhere.lk/pay/checkout';
const md5 = (value: string) => createHash('md5').update(value).digest('hex').toUpperCase();

/** Snapshot ciphertext as the test owner; never decrypt or send existing secrets to a page. */
async function preserveMerchant() {
  const previous = await withKamal((tx) => tx.query.tenantIntegrations.findFirst({ where: (i, { eq }) => eq(i.kind, 'payhere') }));
  return () => withKamal(async (tx) => {
    if (previous) {
      await tx.insert(schema.tenantIntegrations).values(previous).onConflictDoUpdate({
        target: [schema.tenantIntegrations.tenantId, schema.tenantIntegrations.kind],
        set: { config: previous.config, secretCiphertext: previous.secretCiphertext, secretNonce: previous.secretNonce, keyId: previous.keyId },
      });
    } else {
      await tx.delete(schema.tenantIntegrations).where(eq(schema.tenantIntegrations.kind, 'payhere'));
    }
  });
}

async function ledger(checkoutId: string, providerRef: string) {
  return withKamal(async (tx) => {
    const checkout = await tx.query.payhereCheckouts.findFirst({ where: (c, { eq }) => eq(c.id, checkoutId) });
    const payments = await tx.query.payments.findMany({ where: (p, { and, eq }) => and(eq(p.method, 'card'), eq(p.providerRef, providerRef)) });
    const payment = payments[0];
    const allocations = payment ? await tx.query.paymentAllocations.findMany({ where: (a, { eq }) => eq(a.paymentId, payment.id), orderBy: (a, { asc }) => asc(a.invoiceLineId) }) : [];
    const receipts = payment ? await tx.query.receipts.findMany({ where: (r, { eq }) => eq(r.paymentId, payment.id) }) : [];
    return {
      status: checkout?.status,
      amountCents: checkout?.amountCents,
      merchantId: checkout?.merchantId,
      currency: checkout?.currency,
      mode: checkout?.mode,
      studentId: checkout?.studentId,
      paymentId: checkout?.paymentId ?? null,
      paymentIds: payments.map((p) => p.id),
      allocations: allocations.map((a) => ({ lineId: a.invoiceLineId, amountCents: a.amountCents })),
      receiptIds: receipts.map((r) => r.id),
    };
  });
}

/** Real browser/API/ledger/storage; only the external gateway boundary is intercepted. */
test('J-02 FEE-03/FEE-04: two months by card → verified notify → unlock → receipt; reject forgery and replay once', async ({ page, browser }, info) => {
  test.slow(); // Owner setup, student checkout, polling, PDF generation and replay verification.
  const months = [colomboMonth(), colomboMonth(1)];
  const [student] = await prepareStudents({ from: info.project.name === 'mobile-chrome' ? 1910 : 1880, count: 1, months });
  if (!student) throw new Error('No J-02 journey student');
  const restoreMerchant = await preserveMerchant();
  const studentContext = await browser.newContext({ ...info.project.use, extraHTTPHeaders: { 'x-forwarded-for': `10.35.0.${info.project.name === 'mobile-chrome' ? 2 : 1}` } });
  const studentPage = await studentContext.newPage();
  let ownerReady = false;
  try {
    await loginStaffCached(page, 'kamalphysics', KAMAL.email, PASSWORD, KAMAL.seedPhone);
    ownerReady = true;
    expect((await pageApi(page, 'PATCH', '/api/v1/admin/settings/payhere', { enabled: true, mode: 'sandbox', merchantId: MERCHANT, merchantSecret: SECRET })).status).toBe(200);
    await reversePaymentsFor(page, student.studentId, student.lineIds, 'J-02 journey reset');
    await loginStudentOnAnyDevice(studentPage, 'kamalphysics', student.phone, PASSWORD);
    await studentPage.goto(tenantUrl('kamalphysics', '/app/pay'));
    const card = studentPage.getByRole('region', { name: 'Pay by card' });
    await expect(card).toBeVisible();
    const pay = card.getByRole('button', { name: /^Pay .+ by card$/ });
    await hydrated(pay);
    const checkboxes = card.getByRole('checkbox');
    for (const checkbox of await checkboxes.all()) {
      await checkbox.setChecked(student.lineIds.includes(await checkbox.inputValue()));
    }
    await expect(card.locator('input:checked')).toHaveCount(2);
    await expectNoSeriousA11yViolations(studentPage);

    // Capture the actual browser form POST; do not contact PayHere or fake a Remix response.
    await studentPage.route(GATEWAY, (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>PayHere test boundary</title>' }));
    const created = studentPage.waitForResponse((r) => r.url().endsWith('/api/v1/me/payments/checkout') && r.request().method() === 'POST');
    const gatewayRequest = studentPage.waitForRequest((r) => r.url() === GATEWAY && r.method() === 'POST');
    await pay.click();
    const response = await created;
    expect(response.status()).toBe(200);
    expect((response.request().postDataJSON() as { lineIds: string[] }).lineIds.sort()).toEqual([...student.lineIds].sort());
    // Navigation can evict fetch bodies from Chrome. Observe the submitted form and stored order.
    const form = Object.fromEntries(new URLSearchParams((await gatewayRequest).postData() ?? ''));
    const checkoutId = form.order_id;
    if (!checkoutId) throw new Error('PayHere form has no order_id');
    await expect(studentPage).toHaveURL(GATEWAY);
    await studentPage.waitForLoadState('load');
    const cents = student.feeCents * months.length;
    const amount = `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
    expect(form).toMatchObject({ merchant_id: MERCHANT, order_id: checkoutId, currency: 'LKR', amount,
      hash: md5(MERCHANT + checkoutId + amount + 'LKR' + md5(SECRET)),
      return_url: tenantUrl('kamalphysics', `/app/pay/return?checkout=${checkoutId}`),
      notify_url: tenantUrl('kamalphysics', '/api/v1/webhooks/payhere/kamalphysics') });
    expect(JSON.stringify(form)).not.toContain(SECRET);

    // A return redirect is not proof of payment: the browser must still show pending and locked.
    await studentPage.goto(form.return_url!);
    await expect(studentPage.getByText('Waiting for PayHere', { exact: true })).toBeVisible();
    for (const month of months) expect(await monthUnlocked(student.studentId, student.classId, month)).toBe(false);
    const reference = `J02-${randomUUID()}`;
    const before = await ledger(checkoutId, reference);
    expect(before).toMatchObject({ status: 'pending', amountCents: cents, merchantId: MERCHANT, currency: 'LKR', mode: 'sandbox', studentId: student.studentId, paymentId: null, paymentIds: [], receiptIds: [] });
    const pending = checkoutStatusSchema.parse((await pageApi(studentPage, 'GET', `/api/v1/me/payments/checkout/${checkoutId}`)).body);
    expect(pending).toEqual({ checkoutId, status: 'pending', receiptId: null });
    const fields = { merchant_id: MERCHANT, order_id: checkoutId, payment_id: reference, payhere_amount: amount, payhere_currency: 'LKR', status_code: '2' };
    const signature = md5(MERCHANT + checkoutId + amount + 'LKR' + '2' + md5(SECRET));
    const notify = (md5sig: string) => studentPage.request.post(`http://127.0.0.1:${API_PORT}/api/v1/webhooks/payhere/kamalphysics`, {
      headers: { 'x-forwarded-host': 'kamalphysics.localhost' }, form: { ...fields, md5sig },
    });
    expect((await notify('0'.repeat(32))).status()).toBe(403);
    expect(await ledger(checkoutId, reference)).toEqual(before);
    for (const month of months) expect(await monthUnlocked(student.studentId, student.classId, month)).toBe(false);

    const accepted = await notify(signature);
    expect(accepted.status()).toBe(200);
    expect(await accepted.text()).toBe('OK');
    await expect(studentPage.getByText('Payment received', { exact: true })).toBeVisible();
    await expect(studentPage.getByRole('button', { name: 'Download receipt' })).toBeVisible();
    for (const month of months) expect(await monthUnlocked(student.studentId, student.classId, month)).toBe(true);
    const paid = await ledger(checkoutId, reference);
    expect(paid.status).toBe('paid');
    expect(paid.paymentIds).toHaveLength(1);
    expect(paid.paymentId).toBe(paid.paymentIds[0]);
    expect(paid.allocations.map((a) => a.lineId)).toEqual([...student.lineIds].sort());
    expect(paid.allocations.reduce((sum, a) => sum + a.amountCents, 0)).toBe(cents);
    expect(paid.receiptIds).toHaveLength(1);
    const status = checkoutStatusSchema.parse((await pageApi(studentPage, 'GET', `/api/v1/me/payments/checkout/${checkoutId}`)).body);
    expect(status).toMatchObject({ status: 'paid', receiptId: paid.receiptIds[0] });
    expect((await notify(signature)).status()).toBe(200);
    expect(await ledger(checkoutId, reference)).toEqual(paid);

    const receiptId = status.receiptId!;
    await expect.poll(async () => (await pageApi(studentPage, 'GET', `/api/v1/receipts/${receiptId}/pdf`)).status, { timeout: 20_000 }).toBe(200);
    const signed = (await pageApi<{ url: string }>(studentPage, 'GET', `/api/v1/receipts/${receiptId}/pdf`)).body;
    const pdf = await studentPage.request.get(signed.url);
    expect(pdf.ok()).toBe(true);
    expect((await pdf.body()).subarray(0, 5).toString()).toBe('%PDF-');
    await expectNoSeriousA11yViolations(studentPage);
  } finally {
    try {
      if (ownerReady) await reversePaymentsFor(page, student.studentId, student.lineIds, 'J-02 journey cleanup');
    } finally {
      try { await restoreMerchant(); } finally { await studentContext.close(); }
    }
  }
});
