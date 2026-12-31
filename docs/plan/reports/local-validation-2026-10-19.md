# Local development and test audit — 19 Oct 2026

Scope: inspect the existing development/test process and run the existing suites on the local Docker stack. No feature implementation or test fixes were requested. Revision: `120c6494ec5082c0f14e1474472b1b3ce8b41c86` (#63).

This records the initial audit before fixes were authorized. See [the subsequent fix report](test-fixes-2026-10-19.md) for the current validation results. Playwright replaces its default report and test-results directory on later runs, so those artifact paths now refer to the latest verification rather than the original 60-test audit.

## Results

| Check | Result |
| --- | --- |
| `pnpm lint` | Pass (2 tasks executed, 2 cached) |
| `pnpm typecheck` | Pass (3 tasks executed, 4 cached) |
| UI | 58 passed |
| Database, including tenant isolation | 509 passed |
| Site | 77 passed |
| Types | 146 passed |
| Web | 475 passed |
| API | 1,045 passed, 12 failed, 14 skipped in the full API run |
| Valkey/BullMQ follow-up | All 14 previously skipped tests passed against local port 56379 |
| Production builds | Web, site and API all passed (fresh builds, no cache) |
| Desktop/mobile Playwright | 57 passed, 1 failed, 2 skipped; full suite completed in 10.7 minutes |

Final local result: **2,324 Vitest tests passed, 12 failed** after running the 14 initially skipped Valkey tests separately. **Playwright: 57 passed, 1 failed, 2 skipped** (the deferred video/Zoom J-05 in each browser project). The full local validation is **not green**. All available package suites and both browser projects were attempted; no application/test fixes were made to hide failures.

Browser report: `e2e/playwright-report/index.html` (git-ignored). View with `pnpm --filter @remix/e2e exec playwright show-report`. The run used production builds on ports 3101/4100, the existing local Postgres/S3 services, and Chromium desktop/Pixel 7 emulation. It did not use the development web server or a real payment/SMS provider.

The unrestricted root `pnpm test` initially failed with three UI worker startup timeouts. Rerunning packages serially with two Vitest workers completed the UI suite. This does not establish that the default root test command is reliable on this machine.

Commands used for the bounded run:

```powershell
node node_modules/turbo/bin/turbo run test --concurrency=1 -- --maxWorkers=2
# The API failure stopped Turbo; execute the remaining packages separately:
node node_modules/turbo/bin/turbo run test --filter=@remix/web --filter=@remix/types --concurrency=1 -- --maxWorkers=2
$env:VALKEY_URL='redis://127.0.0.1:56379'
pnpm --filter @remix/api exec vitest run --project=valkey --maxWorkers=2
```

Build and browser commands (separate ports preserve the user's dev server ports):

```powershell
$env:WEB_API_REWRITE='true'
$env:API_INTERNAL_URL='http://localhost:4100'
node node_modules/turbo/bin/turbo run build --concurrency=1 --env-mode=loose --force
$env:E2E_API_PORT='4100'
$env:E2E_WEB_PORT='3101'
pnpm e2e
```

## Failures and environment findings

1. **Mailpit prevents `pnpm dev` starting.** Windows refuses binding `127.0.0.1:8025`. A process kill is not a sufficient remedy for a Windows-reserved/blocked port. Saved `MAILPIT_UI_PORT=18025` in the existing git-ignored `infra/docker/.env`, preserving other settings. `pnpm dev:stack` then succeeded and Postgres, Valkey, Mailpit and S3 all became healthy. Mailpit UI: `http://localhost:18025`. The orphan-container warning about old web/API containers was not the fatal error; no orphan containers were deleted.

2. **Default tests miss the configured Valkey port.** The local Compose configuration publishes Valkey at `56379`. `apps/api/test/valkey/support.ts` defaults to `6379` and does not load that Compose override. Its 14 tests skipped during the API run, then all passed with `VALKEY_URL=redis://127.0.0.1:56379`. Local test success must account for these skips explicitly.

3. **Two SMS sweep integration assertions fail.** In `apps/api/test/integration/sms-wallet.int.test.ts:254`, stale-message refund returns 0 instead of 1; at line 270, a recovered queued message remains `pending` instead of `queued`. The integration fixture fixes the application clock at `2026-10-15T04:30:00Z` (`support/db-app.ts:28`). SMS message insertion uses the database's real timestamp, while the sweep cutoff uses the fixed application clock. On 19 Oct, advancing that fixture clock by 31 minutes does not make the database-created message stale. This is a clock-consistency defect in the test/application seam; it does not demonstrate a production delivery failure.

4. **Ten staff invite integration assertions fail.** `apps/api/test/integration/staff.int.test.ts` receives 500 on expected invite creation, with later revoke assertions failing after creation failed. The likely cause is the same clock mismatch: `StaffService.invite` sets expiry from the fixed 15 Oct application clock plus 72 hours, but omits `createdAt`, letting the database use 19 Oct. The database requires `expires_at > created_at` (`0003_auth_completion.sql`). This explanation follows from the code and dates; no corrective code change or counterfactual rerun was performed.

The API run also passed the real S3 adapter tests, all 13 PayHere checkout/notify integration tests, ledger property tests, and the invoice performance test (5 tenants × 2,000 students; invoice generation reported 46.4 seconds). This performance test does not satisfy the phase's separate 50-tenant exit criterion.

5. **Mobile J-04 keyboard focus assertion fails.** `e2e/tests/cash-manual.spec.ts:58` expects the first invoice checkbox to receive focus after searching for a student and pressing Tab, Tab, Enter. In `mobile-chrome`, the checkbox exists but remains inactive for the full 10-second assertion timeout. Failure occurs before the payment submission, so it does not establish a failed financial transaction. The desktop version passed end to end. No retry or focus workaround was added. Screenshot, trace and error context are retained under `e2e/test-results/cash-manual-J-04-FEE-07-FE-eecff--SMS-→-student-sees-payment-mobile-chrome/`.

## Latest pushed commit CI

Verified the exact revision against [CI run 38072542990](https://github.com/ReccaLabs/Remix/actions/runs/38072542990). All six jobs succeeded: lint/typecheck/test/build, tenant isolation, E2E journeys, API image build/smoke/Trivy, gitleaks, and Semgrep. Historical CI success and this local run are distinct evidence; the current date-dependent failures remain open.

## Process gaps

- `pnpm dev` starts infrastructure, applies migrations, seeds only when no tenants exist, then starts site/web/API development servers. It does not run the test suites.
- Root `pnpm test` runs Vitest; browser journeys require `pnpm e2e` separately and built web/API servers. The standard Playwright setup deliberately refuses to reuse a development server.
- No J-02 PayHere browser journey exists in the current E2E suite. PayHere has integration and component coverage, but that is not a browser checkout journey or a real provider sandbox payment.
- `e2e/tests/bank-slips.spec.ts:167` still has the TODO for slip approval/rejection SMS assertions, even though #61 is now merged. API slip-SMS tests passed.
- The video-token/Zoom-join half of J-05 is explicitly `test.fixme`, deferred to Phases 4–5.
- The Phase 3 board and plan index still describe merged Slips/SMS/PayHere/Fees work as in progress or waiting. The 5 Oct pause snapshot is historical, not the current status.
- Phase 3 closeout still needs the missing browser coverage, live PayHere sandbox evidence, cashier throughput measurements, 50-tenant invoice performance evidence, and the required independent security reviews. Passing the existing CI suite alone does not establish completion of all phase acceptance criteria.

## Changes made

Only the git-ignored local Mailpit port setting and this report. No application logic, test assertions, migrations, tracked configuration, commits or pushes were changed. Existing dev tenants were preserved; migrations were applied successfully, and the database contained all three dev tenants without reseeding.
