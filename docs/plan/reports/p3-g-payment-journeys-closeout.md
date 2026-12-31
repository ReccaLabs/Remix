# Phase 3 payment browser coverage closeout — 19 Oct 2026

- Status: done for the requested browser coverage. Phase 3 remains open.
- Branch / PR: local changes based on `120c649`; no commit/push/PR requested.
- Feature IDs: FEE-03/04 (J-02), FEE-05/06 and MSG-04 (J-03).
- Scope: complete the missing PayHere browser journey and slip approval/rejection SMS assertions. No application logic, API contracts or database migrations changed in this task. Earlier bug fixes remain separate local changes documented in `test-fixes-2026-10-19.md`.

## Coverage

- **J-02:** a seeded student selects exactly two invoice months through the UI. Capture the actual sandbox form POST, verify its amount, merchant, return/notify URLs and independently calculated signature, and compare its values with the persisted order. Validate pending/paid API responses with the shared schema. The merchant secret must not appear in the submitted form. Simulated provider return leaves the UI pending and months locked. A bad signature receives 403 with no ledger change. A valid signed notify reaches the real controller/ledger, unlocks both months, creates one payment with the exact allocations and one receipt, and serves a real PDF. Replaying the notify leaves payment IDs, allocations and receipt IDs unchanged.
- **J-03:** after keyboard rejection, the opted-in guardian or fallback student receives the reason through the mock SMS gateway; `slip-rejected-<id>` is sent with the correct template. After keyboard approval, the same recipient receives the approval/receipt text; `slip-approved-<id>` is sent with the correct template. Replayed review calls return 200, keep the wallet balance unchanged, and leave exactly one matching delivery after each action's log offset.
- Fixtures use dedicated seeded student windows. Payment cleanup uses the public reversal API, preserving append-only history. J-02 restores the original merchant settings/ciphertext under tenant-scoped owner transactions.
- Only the external PayHere gateway boundary is intercepted. Remix API responses, webhook verification, database/RLS, ledger, storage and receipt worker are real. SMS uses the existing development logging mock. No real payment is taken and no live gateway SMS is sent.

## Validation

| Check | Result |
| --- | --- |
| E2E typecheck | Passed |
| J-02 desktop and mobile | Both passed (52.1 seconds total) |
| J-03 desktop and mobile | Both passed, including correct-recipient delivery, sent message rows and replay/no-debit checks |
| Repository lint | Passed (4 unchanged tasks cached) |
| Repository typecheck | Passed (E2E checked fresh; 6 unchanged tasks cached) |
| Repository Vitest | Passed (6 unchanged package suites cached; 2,337 previously verified passing tests) |

Validation used the existing API/web production builds, already checked earlier in this session;
there were no runtime application source changes in this scope. The full 62-test browser suite
was not repeated: J-03 passed in both projects in the initial combined run, and J-02 passed in
both projects after its capture correction. The latest `e2e/playwright-report/index.html` shows
the final J-02 run; `.turbo/p3-j02-j03-e2e.log` records the J-03 results and initial resolved J-02
failure, while `.turbo/p3-j02-e2e.log` records the final J-02 pass. Reports/logs are git-ignored.

```powershell
pnpm --filter @remix/e2e typecheck
$env:E2E_API_PORT='4100'
$env:E2E_WEB_PORT='3101'
pnpm e2e tests/payhere.spec.ts tests/bank-slips.spec.ts
# After correcting the response capture, verify both J-02 projects again:
pnpm e2e tests/payhere.spec.ts
pnpm lint
pnpm typecheck
$env:VALKEY_URL='redis://127.0.0.1:56379'
node node_modules/turbo/bin/turbo run test --concurrency=1 --env-mode=loose -- --maxWorkers=2
```

## Dependencies and setup

E2E now directly declares the existing shared `@remix/types` workspace package for response validation, and the repository's existing Drizzle ORM version `0.45.3` as a dev dependency for safe fixture restoration. No new library version or production dependency was introduced; lockfile changes are limited to E2E importer entries. The Playwright API receives a dev-only encryption key when none is supplied, so fictional merchant settings can be encrypted through the real settings endpoint.

## Remaining gates

A real PayHere sandbox transaction with public callbacks, the Phase 3 security reviews and performance/throughput exit criteria remain open. These tests do not prove provider-side checkout acceptance or complete Phase 3. The video/Zoom half of J-05 remains deferred to Phases 4–5.

The first combined run passed both J-03 projects and mobile J-02, but desktop J-02 exposed a test
race when Chrome discarded a checkout response body on navigation. The final test observes the
actual submitted form and checks it against the stored order/status endpoint, avoiding response-body
retention entirely. Both J-02 projects then passed without retries. No product logic was changed
to accommodate this test harness issue.
