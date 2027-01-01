# Track 5-B: the Zoom connection

- **Status:** built on the mock, waiting for review. Not approved. Never run against Zoom.
- **Branch:** `feat/p5-b-zoom`, cut from `origin/feat/p5-a-attendance` at `73a9d38` (`origin/main` did not have migration 0034). No PR.
- **Features:** LIV-01, LIV-09, SET-04 (the Zoom part). No scheduling, registrants, join links or attendance events.
- **Contract changes:** none. **New dependencies:** none.

## Built

- Migrations `0035_zoom` and `0036_zoom_rls`: `zoom_connections`, `zoom_oauth_states`, three tenant lookups.
- `integrations/meeting/zoom.provider.ts`: OAuth, account and webhook reading behind `MeetingAuthProvider`. Without a Zoom app: the mock outside production, and a provider that refuses everything in production.
- `modules/zoom/`: status, connect, callback, complete, disconnect, token refresh under a row lock, a daily renewal job (03:40 Colombo), and `POST /api/v1/webhooks/zoom` (signature, address validation, deauthorization).
- Web: Settings → Integrations (card 13a), `/admin/live` (explainer 10a), `/zoom` on the platform host, navigation and "More" entries. English messages only.

## Security

| Table | `remix_app` may insert | may update | may delete |
| --- | --- | --- | --- |
| `zoom_connections` | tenant, Zoom user and account, email, licensed, capacity, connected by and at, refreshed at | the same without tenant, plus status | no |
| `zoom_oauth_states` | tenant, state hash, user, session, return host, expiry, created at | used at | yes (old states) |

- RLS is enabled, **not forced**: the three `SECURITY DEFINER` functions read as the owner before a tenant is known. Each returns tenant ids only and only `remix_app` may run them.
- `remix_readonly` cannot read `state_hash`, `session_id` or `return_host`.
- A trigger makes `disconnected` final and stops a connection moving to another Zoom user.
- Tokens are sealed in `tenant_integrations` (kind `zoom`) with their purpose and connection id.
- The state is 256 random bits, stored hashed, 10 minutes, one use, same institute, person and session.
- One Zoom user serves one institute. The second institute gets 409; its new tokens are dropped, not revoked, so the first keeps working.
- A deauthorization older than the present connection is ignored.
- Audit: `settings.zoom_connect`, `zoom_disconnect`, `zoom_deauthorized`, `zoom_needs_reconnect`.

## Decisions to check

1. `zoom_oauth_states.return_host` is not in ADR 0011. The session cookie belongs to one host, so the callback must send the browser back to the address the owner started on.
2. The ADR's "plan" is stored as `licensed` (yes or no). The provider contract has no plan name.
3. `upcomingClasses` is always 0 and disconnect deletes no meetings: `live_sessions` does not exist. **5-C must count them in `upcomingZoomClasses()` and delete them.**
4. No new error codes. Bad state, account or code: 400 with `errors[].path`. Other institute: 409. Zoom down: 503.
5. Support sessions (impersonation) cannot connect or disconnect. Connecting while already connected answers 409.
6. Only the owner can read the connection. Other staff see the explainer on `/admin/live` with no state.
7. A free Zoom account is refused at connect.

## States that were not designed

| Where | State |
| --- | --- |
| Card | not set up on this server · finishing after Zoom · cancelled or refused · request expired · Zoom refused the code · free account · connected to another institute · already connected · Zoom unreachable · needs reconnecting · disconnect dialog with the number of classes · number changed meanwhile · "switch off renaming in Zoom" step |
| `/admin/live` | teacher or admin (ask the owner) · connected, scheduling comes next · needs reconnecting · not set up · load error |
| Platform | `/zoom`, for a browser ReMix does not know |

Design 13a says "name lock available". The card does not: ReMix cannot lock names.

## Tests

Run on 2 January 2027, Node 24, own stack `remix-p5b` (Postgres 55633, S3 58533, Valkey 56579).

| Check | Result |
| --- | --- |
| `pnpm lint`, `pnpm typecheck` | pass |
| `pnpm build` | pass (3 of 3) |
| `packages/db` | 644 passed |
| `apps/api`, with Valkey and S3 | 1286 passed (38 new Zoom integration tests, 10 new unit tests) |
| `apps/web` · `types` · `site` · `ui` | 593 · 189 · 77 · 59 passed |

Covered: isolation for both tables and the new routes, roles, another institute, one Zoom user on two institutes, replayed, expired and foreign state, two refreshes at once, bad, old and repeated webhooks.

Deliberate breaks: without the row lock two tests failed; without the session check on the state one failed; without the age check on deauthorization one failed.

Tried in the built-in browser (development servers on 3105 and 4105): connect, the callback round trip, the connected card, disconnect, `/admin/live`, `/zoom`, and 375 px width.

Two faults found and fixed on the way:

- The worker process could not start: the meeting module needed a clock the worker does not offer. The existing worker test caught it.
- After connecting, Next's router put the used state and code back into the address bar. Only the browser showed this; the component test cannot, so **check it again after a Next upgrade**.

## Unproven

- **Nothing has talked to Zoom.** The shapes of token, refresh, revoke, `users/me` and `users/me/settings`, the seat fields, user type 2 as "paid", the webhook headers and the items of ADR 0011 §13 come from documentation.
- Refresh-token rotation and what Zoom does to one institute's grant when another connects the same user.
- A refresh that Zoom accepts but whose database commit fails would leave a dead refresh token; the owner would have to connect again.
- The daily job was tested by calling its runner. It was not left to fire from a real schedule.
- Production logs: the API does not log the callback's query string. Whether the reverse proxy does was not checked.
- A session that has expired while the owner is at Zoom leads to the login page; that path was not tried.
- CI has not run (no PR). Playwright, Semgrep, gitleaks and the dependency audit were not run.
- No exit criterion of Phase 5 is ticked. "Token refresh + disconnect + deauthorization handled" is shown on the mock only.

## Set up Zoom (owner)

Set on the API **and** the worker, in the environment only: `ZOOM_CLIENT_ID`, `ZOOM_CLIENT_SECRET`, `ZOOM_WEBHOOK_SECRET_TOKEN`, `ZOOM_REDIRECT_URL` (`https://<platform host>/api/v1/integrations/zoom/callback`), with `INTEGRATIONS_KEY`. The webhook address is `/api/v1/webhooks/zoom`. App settings and scopes: [report of 5-0](p5-0-contracts.md#zoom-marketplace-app).

To try the mock by hand: set `INTEGRATIONS_KEY` in `apps/api/.env`, press "Connect with Zoom", copy `state` from the address of the page that does not load, and open `http://admin.localhost:3001/api/v1/integrations/zoom/callback?code=mock&state=<state>`. The mock forgets its tokens when the API restarts.

## For later tracks

- **5-C:** add the meeting calls to `ZoomProvider` (it has OAuth and webhooks only, so production cannot create meetings yet); get access tokens from `ZoomTokenService.access(tenantId)`; fill `upcomingZoomClasses()`; replace "Scheduling … is coming next" on `/admin/live`.
- **5-E:** the webhook already reads participant events and answers them; handle them in `ZoomWebhookController`.

## Review these files first

1. `packages/db/migrations/0036_zoom_rls.sql`
2. `apps/api/src/modules/zoom/zoom-tokens.service.ts`
3. `apps/api/src/modules/zoom/zoom-connection.service.ts`
4. `apps/api/src/modules/zoom/zoom.controller.ts`
5. `apps/api/src/integrations/meeting/zoom.provider.ts` and `meeting.module.ts`
6. `apps/api/src/config/config.ts`
7. `apps/web/src/lib/zoom.ts` and `components/settings/zoom-card.tsx`
8. `apps/api/test/integration/zoom.int.test.ts`
