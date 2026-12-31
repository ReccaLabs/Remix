# p3-g-fees-journeys report

> Follow-up, 19 Oct: the missing J-02 and J-03 SMS browser coverage below has now been implemented
> and verified locally; see [the closeout report](p3-g-payment-journeys-closeout.md). The original
> report below records the state when PR #63 was written. Phase 3 still needs its real sandbox,
> security and performance gates.

- Status: partial (J-02 not done; J-03 done except the slip SMS assertions). Both depend on PR #62 (PayHere) and PR #61 (slip SMS), which were still OPEN when this was written. Per the brief they were not merged into this branch.
- Branch / PR: `feat/p3-g-fees-journeys` / https://github.com/ReccaLabs/Remix/pull/63
- Journeys: J-04 green in CI · J-09 green in CI · J-05 green in CI (Phase 3 part; the playback-token / Zoom-join half is a `test.fixme`, Phases 4-5) · J-03 green in CI for upload, queue, reject with reason, resubmit, approve, unlock (the slip-rejected / slip-approved SMS assertions are a marked TODO until #61 is on `main`) · J-02 not done (needs #62: checkout, notify webhook, return page)
- UI changes:
  - New tab bar `FeesTabs` (Payments · Invoices · Bank slips · Cash counter) with the waiting-slip count on Bank slips (visible number, spoken "N slips waiting" in the link's accessible name, "99+" cap), `aria-current`, 44 px targets, visible focus, scrolls sideways on a phone. The count comes from `listSlips` (queue tab: from the queue it already loads; other tabs: one-row request; a failed count just hides the number).
  - Role-correct tabs through `allowedFeesTabs` / `resolveFeesTab` (`apps/web/src/lib/fees-tabs.ts`, mirrors `permissions.ts`: three tabs need `fees.read`, the counter also `fees.collect`; an unknown or forbidden `?tab=` falls back to Payments). Reminder button stays owner/admin only (`sms.send`); reversal stays owner only.
  - `fees/loading.tsx` skeleton (title, tab bar, table) with a spoken "Loading fees"; the load-error retry link now returns to the tab that failed (it always pointed at Bank slips before).
  - Cash counter: after "Collect & print receipt" the form resets for the next student, so the change to hand back disappeared. The success banner now says "Give LKR 100.00 change" when there is change.
  - Removed the stale `portal.soon.pay` ("will be here soon") string; nothing used it. `admin.soon.fees` stays because `AdminComingSoon`'s `Section` type still includes `fees`.
  - All text in `messages/en/fees.json`. Component tests + axe: `fees-tabs.test.tsx` (new), `cash-counter.test.tsx` (extended).
- Local checks run: `pnpm --filter @remix/web exec vitest run` on `fees-tabs.test.tsx` and `cash-counter.test.tsx` (pass); `pnpm --filter @remix/web typecheck` and `lint`; `pnpm --filter @remix/e2e typecheck`. No repo-wide test/build/Playwright locally (laptop). CI is the authority.
- CI: all 6 pass on the last run: Lint · typecheck · test · build; Tenant isolation (Postgres 18); E2E journeys (Playwright); API image (build · smoke · Trivy); Secret scan (gitleaks); Static analysis (Semgrep)
- Bugs found and fixed (with tests):
  - Fees tabs had no toast area: `ReminderDialog` calls `useToast`, but `/admin/fees` wrapped its client islands in `IntlIsland` only, so the Invoices tab crashed server-side ("useToast must be used inside ToastProvider") for every user. The component tests wrapped the dialog in a provider themselves, which hid it. Fixed by wrapping the tabs in `PeopleIsland` (`IntlIsland` + `ToastBoundary`), `apps/web/src/app/tenant/admin/(console)/fees/page.tsx`. The regression test is J-09 (a server component page cannot be rendered in jsdom here); say if you want a page-level test added.
  - Test-harness pitfall worth knowing (not a product bug): a Playwright context with `extraHTTPHeaders` (the per-project `X-Forwarded-For`) adds that header to the browser's cross-origin PUT to the slip bucket, so the CORS preflight asks for it and SeaweedFS refuses ("Method PUT is not allowed"). Slip contexts use `scopeClientIp`, which sets the header on app-origin requests only.
- Contract changes / migrations / new dependencies: none. Infra: the CI `e2e` job now also starts the compose `s3` service (SeaweedFS), and `e2e/playwright.config.ts` passes the dev-only `STORAGE_S3_*` to the API and `STORAGE_ORIGIN` to the web server (as `pnpm dev` does). With storage configured the e2e API now uses real storage for receipt PDFs as well.
- Phase 3 exit criteria status (`docs/plan/phase-3.md`):
  - J-02, J-03, J-04, J-05, J-09 green: J-04, J-09, J-05 (Phase 3 part) green; J-03 green apart from the slip SMS assertions; J-02 open (blocked on #62). Not yet a tick.
  - Ledger property tests, monthly invoice job idempotency / 50 tenants: not touched by this track. The invoice job is covered by API tests; J-09 seeds the invoices it would create.
  - Cashier throughput (>= 3 slips/minute keyboard-only, < 30 s per cash student): the flows are keyboard-only and J-03/J-04 run them, but nothing here measures the time.
  - Two-reviewer security review: track 3-S.
- Known issues / TODO:
  - J-02 (PayHere): after #62 merges, resume. Plan: seed a sandbox merchant id/secret through `PATCH /api/v1/admin/settings/payhere` (owner), student picks 2 months, assert the checkout form posts to the PayHere sandbox action URL without navigating there, POST a correctly signed notify to `/api/v1/webhooks/payhere/kamalphysics`, check the return page, months unlocked and receipt; replayed notify creates no second payment, a bad signature is rejected.
  - J-03 SMS: after #61 merges, assert the slip-rejected and slip-approved texts reach `smsRecipient(studentId)` through the mock gateway (`deliveredSms`) and that `slip-rejected-<id>` / `slip-approved-<id>` rows exist in `sms_messages` (TODO comment in `bank-slips.spec.ts`).
  - The reminder send response for a replayed idempotency key reports `queued` = N and the cost again although nothing is charged or sent (`FeeRemindersService.send` counts replayed results). The journey asserts the wallet and the SMS log, not that field. Not changed (contract behaviour); worth a decision.
  - Login limiter: the journeys now reuse one sign-in per staff account (`loginStaffCached`), as `phase2-closeout` already does for the owner, because five logins a minute per account is easily spent by several specs. Failed journeys with retries can still trip it for later specs.
  - Money journeys use fixed seeded-student windows (`from` 1700 / 1730 J-09, 1760 / 1790 J-05, 1820 / 1850 J-03, project-specific); J-02 should take 1880 / 1910.
- Review these files first (max 10): `apps/web/src/app/tenant/admin/(console)/fees/page.tsx`, `apps/web/src/components/fees/fees-tabs.tsx`, `apps/web/src/lib/fees-tabs.ts`, `e2e/support/money.ts`, `e2e/tests/bank-slips.spec.ts`, `e2e/tests/invoices-reminders.spec.ts`, `e2e/tests/locked-months.spec.ts`, `e2e/tests/cash-manual.spec.ts`, `e2e/playwright.config.ts`, `.github/workflows/ci.yml`.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
