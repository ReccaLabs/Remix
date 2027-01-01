# @remix/e2e — Playwright journeys for Phases 1 to 4

End-to-end smoke tests against the **real stack**: Chromium → the built web app (`next start`) →
the built API (`node apps/api/dist/main.js`) → Postgres 18 with row-level security and the dev
seed. The application, ledger and storage are real; SMS uses the development logging gateway.
J-02 intercepts only the external PayHere checkout boundary and submits test-signed notifications
to the real webhook (no provider transaction or card charge). Plan: [docs/plan/04-quality.md §4.3](../docs/plan/04-quality.md).

## Run it

From the repo root (Node 24, Docker running):

```bash
pnpm install
pnpm --filter @remix/e2e exec playwright install chromium   # first time only (Chromium is all we use)

pnpm dev:stack                            # Postgres, Valkey, Mailpit, S3 (waits until healthy)
pnpm db:migrate
pnpm db:seed                              # kamalphysics, royalscience, closedacademy
WEB_API_REWRITE=true pnpm --filter @remix/api --filter @remix/web build
pnpm e2e                                  # = playwright test in this package
```

`WEB_API_REWRITE=true` matters: a production build of `apps/web` only proxies `/api/v1/*` to the
API when it was built with it (rewrites are fixed at build time). Without it the browser has no
API; `global-setup.ts` detects that and says so.

`playwright test` starts the API (`:4000`) and the web app (`:3001`) itself from those builds, so
**nothing else may be listening on those ports** (it fails rather than reuse a dev server, whose CSP
and bundles differ). The stack, migration and seed are *not* started by the tests; `global-setup.ts`
checks the three seeded tenants through the API and fails with the fix if they are missing.

- Report: `pnpm --filter @remix/e2e exec playwright show-report`. Failures keep a trace and a
  screenshot in `e2e/test-results/`.
- One journey: `pnpm e2e tests/staff.spec.ts`, one project: `pnpm e2e --project=chromium`.
- Typecheck: `pnpm --filter @remix/e2e typecheck` (also part of `pnpm typecheck`).

### Different ports or database

| Variable | Default | Notes |
| --- | --- | --- |
| `DATABASE_URL` | `remix_app` on `POSTGRES_PORT` (environment, else `infra/docker/.env`, else 5432) | the API connects as `remix_app`, never the owner |
| `E2E_WEB_PORT` | `3001` | the hosts become `<slug>.localhost:<port>` |
| `E2E_API_PORT` | `4000` | the web build must use the same `API_INTERNAL_URL` (build-time rewrite) |

A second stack beside your dev one: `COMPOSE_PROJECT_NAME=remix-e2e` plus other host ports in
`infra/docker/.env` (git-ignored), then run the same commands.

## What is covered

Hosts: `kamalphysics.localhost:3001`, `royalscience.localhost:3001`,
`closedacademy.localhost:3001` (Chromium resolves `*.localhost` to loopback itself, no hosts file).
Every journey runs in two projects: desktop Chrome and a 390 px wide Pixel-class phone. Only
`phone-360` is for the phone project alone, because touch sizes apply where the pointer is a finger.

| Spec | Journey |
| --- | --- |
| `m1-walking-skeleton` | Nimali Perera logs in on kamalphysics, sees real seeded classes of her institute only, goes Home → Classes → Me, logs out; `/app` redirects to `/login`. No console errors, page errors or `securitypolicyviolation` events |
| `login-errors` | wrong password and unknown phone show the identical generic message |
| `cross-tenant` (J-12, part) | a kamalphysics session cookie replayed on royalscience: `/app` redirects to login and `GET /api/v1/auth/session` is 401; a royalscience student cannot log in on kamalphysics |
| `tenant-status` (TEN-06) | closedacademy student sees "temporarily unavailable" (and the API answers 403); its owner logs in at `/admin/login` and gets only the billing notice |
| `staff` | Kamal logs in by email, sees the admin home with his name and role, logs out |
| `routing` | unknown host is 404; direct `/tenant/...` and `/platform/...` are 404; `?next=//evil.example` ends on `/app` |
| `security-headers` | CSP with a fresh nonce on HTML responses and on the 404 page |
| `accessibility` | axe (WCAG 2.x A/AA): no serious or critical violations on login, classes, home and admin home, colour contrast included |

## Phase 3 money journeys

| Spec | Journey |
| --- | --- |
| `payhere` (J-02) | student selects two months, browser POSTs the signed form to the intercepted sandbox boundary, return page stays pending until verified notify, bad signature leaves months locked, success unlocks both months and serves a receipt PDF, replay creates no second payment/allocation/receipt |
| `cash-manual` (J-04) | cashier takes cash for two months, sees the change, opens the receipt print view, the receipt PDF link serves a PDF, the receipt SMS reaches the guardian through the mock gateway and the wallet is debited once; the student sees the payment |
| `bank-slips` (J-03) | student uploads a slip photo straight to SeaweedFS; the cashier works the queue with the keyboard (S skip, R reject with a reason, A approve); the student sees the reason, resends, and the approved months unlock; rejection/approval SMS reach the correct recipient, have sent message rows, and replay neither sends nor debits again |
| `invoices-reminders` (J-09) | overdue filter on the Invoices tab, "Send reminder SMS to N unpaid", cost preview, queued count, wallet debited exactly the previewed cost, an identical replay charges nothing; a cashier has no SMS controls |
| `locked-months` (J-05, Phase 3 part) | unpaid months are listed unpaid and locked by the unlock rule, a student is refused every staff money action, paying one month unlocks only that month, a reversal locks it again. The lesson part is described below; the Zoom-join part is a `test.fixme` until Phase 5 |

## Phase 4 lesson journeys

| Spec | Journey |
| --- | --- |
| `lessons` (LES-01…05, staff side) | the teacher adds a video with a PDF, the connection drops once, the upload goes on while another admin page opens and finishes, the PDF passes the real check in real storage; then a YouTube link, filters, edit and delete. The video service is answered by the test (`page.route`), the TUS client and the CSP are real |
| `student-lessons` (LES-06…09, student side) | a locked month shows titles and the fee but opens nothing; after a cash payment the video plays with the watermark, saves its position, goes full screen with the watermark, and "Continue watching" returns to the same second; the tute downloads as the student's own copy; YouTube is not contacted before play; unknown lessons are 404. The players are answered by the test, the CSP, storage and progress are real |
| `locked-months` (J-05, lesson part, API level) | for a paid lesson in a locked month an unpaid student gets 403 `PAYMENT_REQUIRED` for the playback pass, the tute and saving progress; all three work after a cash payment and are refused again after the reversal. A student of another institute always gets 404, a visitor without a session 401 |
| `video-lesson` (J-06) | the teacher uploads a video on the admin screen, the list shows Processing, a webhook with a wrong signature changes nothing, the signed one makes it Ready and the open list shows it by itself; a paid student sees the watermark, watches, leaves and comes back to the same second |
| `phone-360` (phone only) | every student page and every admin Lessons screen at 360 px: nothing sticks out sideways, touch targets are at least 44 px, axe is clean, one picture of each in `test-results/` |

What the lesson journeys share is in `support/lessons.ts` (the stand-in upload host and player, the
signed webhook, adding and deleting lessons) and `support/look.ts` (the checks per width). The mock
video provider says "processing" the first time the API asks about a video and "ready" the next time;
the API asks only after a webhook or "Check again". A journey never sets a status in the database.

These need SeaweedFS (`pnpm dev:stack` starts it; CI starts the `s3` compose service). The API and web
servers are started with its dev-only keys (`STORAGE_S3_*`, `STORAGE_ORIGIN`, `VIDEO_UPLOAD_ORIGIN`, `VIDEO_PLAYER_ORIGIN`, see `playwright.config.ts`).
Fixtures in `support/money.ts` append invoice months for seeded students (each journey has its own
student window, see below), credit the test tenant's SMS wallet as the owner role, and undo payments through the
owner's reversal API, so history stays append-only and a retried run starts clean. `loginStaffCached`
reuses one real sign-in per staff account, because the login limiter allows five a minute.
Do not put `extraHTTPHeaders` on a context that uploads to the bucket: the header would join the
CORS preflight (use `scopeClientIp`).

J-02 uses fictional merchant credentials and seeded student windows 1880/1910 (desktop/mobile).
The test API has a dev-only encryption key, or uses `INTEGRATIONS_KEY` from the environment.
The journey snapshots and restores the tenant's original merchant config and ciphertext without
decrypting existing secrets. External-stack runs need an API with an integration key configured.
The provider signature is built independently in the test; the submitted browser form is checked
against the persisted order and the real status API. This provides deterministic browser coverage, not evidence of a live PayHere sandbox
transaction; a real sandbox payment with public callbacks remains a separate Phase 3 gate.

**Student windows** (`prepareStudents({ from })`, 30 numbers each, desktop/phone): 1700/1730 invoices,
1760/1790 locked months, 1820/1850 bank slips, 1880/1910 PayHere, 1940/1970 student lessons, 2000/2030
locked lessons, 2060/2090 J-06, 2120 the 360 px check (phone). Cash uses 1530/1550, the Phase 2 closeout
1501 to 1522. The next free one is 2150. Use a fresh database when the month changes: several journeys
add this month and the next one, and last month's run leaves a third open month.

## Rules for new journeys

- Real API and seeded DB only. Independent of each other and of run order.
- **Login limits.** The API's login limiter is 5 attempts per minute per phone and 20 per minute
  per client IP. The config gives each project its own client IP (`X-Forwarded-For`, trusted from
  loopback) and `support/accounts.ts` hands each journey its own seeded student. A journey that
  logs in picks a student nobody else uses; do not put a new login on an existing student.
- Use roles and visible text (`getByRole`, `getByLabel`), and `support/accounts.ts` for the seed data.
- Seed data is dev-only (password `remix-dev-password`, `packages/db/README.md`). Never real credentials.

## Phase 2 closeout

`tests/phase2-closeout.spec.ts` runs in both desktop and phone projects: J-01 device replacement
and admin revocation, J-08 500 valid CSV students plus three rejected rows, owner/cashier invite
acceptance and SMS two-step with computer trust, teacher/cashier permissions, and tenant theme.
The test-only API launcher captures the existing development mock SMS log in `mock-sms.log`
(git-ignored) so journeys can read fresh invite links and codes. No production endpoint exposes
these values. CI runs the same complete `pnpm e2e` command.

For a local staging demo, start `pnpm stack:prod`, then run the journeys with
`E2E_EXTERNAL_STACK=true` (and `E2E_API_PORT` / `E2E_WEB_PORT` when using different ports).
Playwright verifies the existing production containers and captures their development mock SMS
output with `docker logs`; it stops that log reader after the run. Set `E2E_API_CONTAINER` if the
API container is named differently. Stop the app containers with `pnpm stack:prod:down` afterwards.
