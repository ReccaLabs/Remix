# Test failure fixes — 19 Oct 2026

Scope: resolve the 12 API assertions and mobile J-04 focus failure identified in [the local validation audit](local-validation-2026-10-19.md). This is the first Phase 3 closeout task, not completion of the entire phase.

## Changes

- **STF-01 staff invitations:** write `createdAt` from the same injected clock as the 72-hour expiry. Previously the DB generated creation time using its real clock while expiry used the manual clock in tests, so an invite dated 15 Oct could have an 18 Oct expiry and a 19 Oct creation time, violating the database constraint. The existing integration test now asserts the stored creation instant equals the application clock.
- **MSG-02 SMS sweep fixtures:** align the two pending-message fixture timestamps with the manual application clock using the test's owner connection and tenant transaction. The application intentionally cannot write SMS creation timestamps; its column grants remain intact. The tests advance time and exercise the real wallet/sweep code. The refund test additionally verifies that a fresh message is not refunded before advancing time.
- **FEE-07 cash-counter focus:** focus the invoice checkbox in a layout effect after the chosen student's months are committed to the DOM. A single animation-frame callback could run before React committed the async result and silently miss the input. A component regression test with animation frames withheld verifies focus does not depend on that callback. The browser assertion is retained without a forced focus; its 10-second assertion timeout is unchanged.
- **J-04 overall test budget:** the first browser verification passed focus, payment, print and reset checks in both projects, then hit the generic 45-second test timeout while fetching the receipt PDF. S3 itself answered a local probe in ~11 ms. Mark this long multi-user, multi-viewport journey `test.slow()` (135 seconds total), matching the existing Phase 2 closeout pattern. This budget includes logins, three screens at four viewport sizes, accessibility, PDF and SMS checks; it is not a measurement of cashier throughput. Individual assertions and all payment/PDF/SMS checks remain intact.

No dependency, API contract, schema, migration or database permission changes.

## Validation

| Check | Result |
| --- | --- |
| Staff invitations + SMS wallet integration | 62 passed; includes all 12 previously failing assertions |
| Cash counter + card-scanning components | 14 passed, including the new focus regression |
| Repository lint | Passed |
| Repository typecheck | Passed |
| Complete API suite | 1,071 passed, no skips; includes Valkey/BullMQ |
| Repository Vitest suites | All 2,337 passed, no failures or skips; 6 packages executed without cache |
| Fresh API/web builds | Both passed, fresh builds without cache |
| J-04 desktop + mobile Playwright | Both passed (2 tests, 3.6 minutes), including focus, payment, receipt PDF, SMS and student history |

Full Vitest validation uses serial package execution and two workers, with `VALKEY_URL=redis://127.0.0.1:56379` explicitly propagated to match the local Docker stack. Browser verification uses production builds on ports 3101/4100 and the existing local seeded database and S3 service.

Full test counts: API 1,071; database 509; web 476; types 146; site 77; UI 58. Lint and typecheck passed across the repository; unchanged lint/typecheck tasks used Turbo cache. The complete Vitest run took 13m30.82s on this machine.

The final browser run used the updated spec's standard `test.slow()` budget without a CLI timeout override. E2E typecheck was rerun and passed after that spec change. The complete 60-test Playwright suite was not repeated after the fixes: this follow-up reran both affected J-04 projects. The initial audit records the other journeys and its two explicit deferred J-05 skips.

Commands:

```powershell
pnpm lint
pnpm typecheck
$env:VALKEY_URL='redis://127.0.0.1:56379'
node node_modules/turbo/bin/turbo run test --concurrency=1 --env-mode=loose -- --maxWorkers=2
$env:WEB_API_REWRITE='true'
$env:API_INTERNAL_URL='http://localhost:4100'
node node_modules/turbo/bin/turbo run build --filter=@remix/api --filter=@remix/web --concurrency=1 --env-mode=loose --force
pnpm --filter @remix/e2e typecheck
$env:E2E_API_PORT='4100'
$env:E2E_WEB_PORT='3101'
pnpm e2e tests/cash-manual.spec.ts
```

Latest browser report: `e2e/playwright-report/index.html`; local run log: `.turbo/j04-fix-e2e.log` (both git-ignored).

## Remaining Phase 3 work

J-02 PayHere browser coverage and a real sandbox payment, slip approval/rejection SMS browser assertions, throughput/50-tenant performance evidence and the required independent security reviews remain outside this fix. The video/Zoom half of J-05 is deferred to Phases 4–5. No commit, push or merge was requested.
