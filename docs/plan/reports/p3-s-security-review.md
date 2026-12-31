# 3-S security review report

- Status: done
- Branch / PR: `feat/p3-s-security-review`, not committed or pushed yet
- Feature IDs: done: review of FEE-01, 04, 05, 06, 09, 11, SET-02, MSG-02 | not done: the follow-ups below
- Gates: see the end of this file
- CI: not run (nothing pushed)
- Migrations added: `0023_p3s_money_fixes.sql`, `0024_p3s_money_fixes_security.sql`
- Contract changes (packages/types): `paymentSchema.cardIssue`, `payhereSettingsSchema.sandboxFeesAllowed`, `approveSlipSchema.confirmLowAmount`, `slipReferenceKey()`, stricter `submitSlipSchema.reference`
- New dependencies: none

## How it was reviewed

Two Claude reviewers read the PayHere, slip, ledger, secret and SMS wallet code independently. The lead checked each finding in the code before fixing it. No human has reviewed it.

Both found these sound: signature compare, order matching, idempotency keys, append-only grants, slip approval locks, wallet trigger, secret encryption and signed URLs. Neither found cross-tenant access or a way around the signature.

## Findings and fixes

| # | Severity | Finding | Fix |
| --- | --- | --- | --- |
| 1 | High | With PayHere left in sandbox mode, a public test card unlocked real months | Sandbox may pay fees only where `PAYHERE_SANDBOX_FEES` allows it; off by default in production |
| 2 | High | A re-opened enrolment was never billed again, so the student could not pay | One **live** line per month; voided lines stay as history |
| 3 | High | Moving a student within the month kept the old class on the bill, so paying unlocked the wrong class | The unpaid line is voided and the new class billed; a paid one refuses the move |
| 4 | Medium | Changing PayHere credentials rejected payments already in progress | The previous credentials work for 24 h, only for older orders |
| 5 | Medium | A second real charge on one order looked like a replay | Recorded and shown as "Charged twice" |
| 6 | Medium | Changing the amount or a dash hid a reused slip; a slip for LKR 1 could be approved without notice | Letters and digits only, amount ignored; a lower amount needs a confirmation |
| 7 | Medium | Anyone could grow the append-only audit table through the webhook | One row per reason and order in 10 minutes; unknown ids not stored |
| 8 | Medium | `past_due` tenants were not invoiced although their students keep access | Included in the monthly job |
| 9 | Low | Stale SMS debits were not refunded when reminders were off | The sweep always runs |
| 10 | Low | Chargebacks were stored but shown nowhere | "Chargeback" badge, help text and filter |
| 11 | Low | The PDF of a reversed receipt still looked valid | It is rendered again with REVERSED |
| 12 | Low | A slip photo with GPS data could be stored again after processing | The hourly clean-up deletes it |
| 13 | Low | A slip stayed on "Checking" when its job failed during a storage outage | The hourly clean-up runs a failed job again |
| 14 | Low | Enrolment changes and the invoice job took locks in opposite order | Same order everywhere |
| 15 | Low | "Last test: Paid" stayed after the credentials changed | Cleared |

The review also showed that `turbo` returned cached typecheck and test results for a package after its **dependency** changed, so a broken contract could pass locally. `turbo.json` now includes dependencies in the cache key.

## Security-relevant changes

- `packages/db/migrations/0024_p3s_money_fixes_security.sql`: column grants, checkout guard, `invoice_job_tenants()`
- `apps/api/src/modules/fees/checkouts.service.ts`: replaced credentials, second charge, sandbox, audit sampling
- `apps/api/src/modules/fees/payhere-settings.service.ts`: previous secret stays encrypted; sandbox refused
- `apps/api/src/modules/fees/invoice-generation.ts` and `classes.service.ts`: re-billing and moves

## Known issues / TODO

- An institute already in sandbox mode with card payments on loses the Pay by card button when this reaches production. That is intended.
- Rotating `INTEGRATIONS_KEY` needs a re-encryption script; there is none yet.
- A resized or re-photographed slip with a different reference is not detected (no image comparison).
- HEIC decoding has no hard time limit; it should run in a worker thread.
- SMS rows left on `queued` after their job expired are not repaired.
- A real PayHere sandbox payment has never been run end to end.

## Review these files first

1. `packages/db/migrations/0023_p3s_money_fixes.sql`, `0024_p3s_money_fixes_security.sql`
2. `apps/api/src/modules/fees/checkouts.service.ts`
3. `apps/api/src/modules/fees/payhere-settings.service.ts`
4. `apps/api/src/modules/fees/invoice-generation.ts`
5. `apps/api/src/modules/classes/classes.service.ts`
6. `apps/api/src/modules/slips/slips.service.ts`
7. `apps/api/test/integration/payhere-checkout.int.test.ts`

## Gates

Run uncached on 31 Dec 2026, with tracks 3-S and 4-A in the same working tree:

| Gate | Result |
| --- | --- |
| `pnpm lint`, `pnpm typecheck`, `pnpm build` | pass |
| `pnpm test` | types 154, site 77, ui 58, db 524, web 480, api 1092 passed; 3 S3 tests skipped there |
| S3 storage tests, against a temporary SeaweedFS | 3 passed |
| Playwright journeys, desktop and phone, installed Chrome | 60 passed, 2 skipped |

**Test harness fix.** API tests failed at random on macOS (a 404, a dropped connection). Supertest opened a new wildcard server for each request, and macOS sometimes gave it a port another program already held on `127.0.0.1`, so that program answered. A probe showed 4 wrong answers in 5,000 servers, and none when bound to `127.0.0.1`. The two test app helpers now listen once on loopback.
