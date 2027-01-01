# Track 5-0: contracts and Zoom decision

- **Status:** built, waiting for the owner's review. ADR 0011 is *proposed*.
- **Branch:** `feat/p5-0-contracts`, cut from `feat/p4-s-security-review` at `dafdbb7`. No PR.
- **Features:** contracts for LIV-01…07, LIV-09, ATT-01…03, SET-04. Nothing a user can see; no endpoint, migration or screen.

**Nothing here has talked to Zoom.** Every Zoom fact in [ADR 0011](../../decisions/0011-zoom-live-classes.md) comes from Zoom's documentation and is linked. Ten questions need a real account; they are listed in its §13.

## Built

- [ADR 0011](../../decisions/0011-zoom-live-classes.md): connection, tokens, registrants, names, join link, webhooks, attendance, SMS, data model.
- [Phase 5 board](../phase-5.md): tracks, migration numbers from 0033, missing designs, what the owner must do.
- Contracts: `live.ts`, `attendance.ts`, `zoom.ts` and 20 endpoints in `routes.ts`. Error codes `MEETING_PROVIDER_UNAVAILABLE` and `JOIN_NOT_OPEN`. Optional `attendanceToday` on the dashboard.
- Permissions `live.read`, `live.write`, `attendance.read`, `attendance.write` for owner, admin and teacher. Connecting Zoom and the attendance settings stay with `settings.manage` (owner).
- `MeetingProvider`: change a meeting, fresh host link, remove a registrant, list visits, read a webhook. New `MeetingAuthProvider` for OAuth and tokens. The mock does both.
- `zoom-webhook.ts`: signature, time window, address validation, event reading. Pure functions, connected to no route.

## Main decisions

| Question | Decision |
| --- | --- |
| App and account | one user-managed Zoom app; one Zoom account per institute |
| Redirect | one fixed address on the platform host; the code is exchanged only by the owner's own session |
| Email | a new random alias per registration at our own domain that accepts no mail |
| Repeat | a repeat in ReMix; one Zoom meeting per date, so an unpaid month is never included |
| Who gets in | `canAccess` only, checked again at each join request |
| Join link | one endpoint, from 10 minutes before the start |
| Names | sent as "Name · BR-number"; no promise that they are locked |
| Attendance | Zoom's list after the class decides; no list means nobody is absent |
| Late and left early together | late is shown |
| Manual against Zoom | manual wins, and can be taken back |
| Absent SMS | off by default, 15 minutes after the result, once, held back when somebody was not recognised |

## Different from the prompt or the plan

- **The report API is not used.** It needs an admin scope. `past_meetings/{id}/participants` gives the same times with a user scope.
- **Track split:** `class_sessions` is built in 5-A and the join API in 5-C. Reasons are on the board.
- **Removed from `MeetingProvider`:** `recurrence`, and the `idempotencyKey` of create and register, because Zoom has no such key and the mock promised something that would not happen. `createMeeting` no longer returns the host link. Nothing used them. The two old mock tests were replaced by 11 new ones.
- **Three switches of design 10c** have no field: auto-register, lock names, save recording (see the board).
- **The roadmap's fallback does not hold:** an unpublished app works only inside our own Zoom account. Pilots need Zoom's approval as a beta app, or the published app.

## Tests

Run on 1 January 2027, Node 24.

| Check | Result |
| --- | --- |
| `pnpm typecheck` | pass, all 7 packages |
| lint of api, web, site, ui | pass (the other packages have no lint script) |
| `packages/types` | 189 passed (29 new) |
| API unit tests | 658 passed (21 more than in the 4-S report) |
| Web tests | 579 passed |

Not run: database, integration, Valkey and S3 tests, `pnpm build`, Playwright. This track changes no endpoint, table or page.

The expected signatures in the webhook test were computed with Python, outside the code. Event bodies have the documented shape with invented values. They are **not recordings**, so they do not count for the exit criterion.

- Migrations: none. New dependencies: none. Containers or servers started: none.

## Zoom Marketplace app

Sources: [create an OAuth app](https://developers.zoom.us/docs/build-flow/create-oauth-apps/), [webhooks](https://developers.zoom.us/docs/api/webhooks/), [submit for review](https://developers.zoom.us/docs/distribute/app-submission/submit-apps-review/), [verify domains](https://developers.zoom.us/docs/distribute/app-submission/verify-domains/), [beta apps](https://developers.zoom.us/docs/distribute/sharing-private-and-beta-apps/). Names of buttons may differ a little.

1. Sign in at marketplace.zoom.us with a Zoom account that belongs to Recca Labs and has the "Zoom for developers" role. For tests use a **Pro** licence, plus a second Zoom user as the student.
2. Develop → Build App → **General App**. Managed by: **User-managed**.
3. **Redirect URL.** Production: `https://admin.remix.lk/api/v1/integrations/zoom/callback`. Development: the same path on the tunnel address of local staging. Put the same address in the **OAuth allow list** and switch on **Strict Mode URL**.
4. **Scopes**, exactly these ten, each with a sentence why (ADR 0011 §1 has the reasons): `user:read:user`, `user:read:settings`, `meeting:write:meeting`, `meeting:update:meeting`, `meeting:delete:meeting`, `meeting:read:meeting`, `meeting:write:registrant`, `meeting:delete:registrant`, `meeting:read:participant`, `meeting:read:list_past_participants`.
5. **Event subscription**, as soon as 5-B runs, because Zoom checks the address at once: `https://admin.remix.lk/api/v1/webhooks/zoom` (development: the tunnel). Events: Start Meeting, End Meeting, Participant/Host joined meeting, Participant/Host left meeting. Receivers: **only users who have added this app**. `app_deauthorized` belongs to the app itself; Zoom sends it for production apps.
6. Keep client id, client secret and webhook **secret token** in a password manager, separately for development and production. They go into environment secrets, never into chat or Git. 5-B names the variables.
7. In the teacher's Zoom settings: switch off **Allow participants to rename themselves**.

**For the review** Zoom asks for:

- verified domains (redirect, webhook, privacy, terms);
- addresses on our domain for privacy policy, terms, support and documentation (how to add, use and remove the app);
- a **test plan**, as a document or video, that shows every scope in use, with a working ReMix owner login and a student login with sample data;
- a reason for every scope, no unused scopes, a technical description (how tokens are stored, TLS 1.2 or newer, security testing);
- the production client id for the first submission.

Choose **unlisted** publishing if institutes should connect only from ReMix. For a pilot before the review ends, apply for a **beta app**: Zoom approves it too and asks for evidence of secure development and of static and dynamic security tests.

## Unproven

- Everything in ADR 0011 §13. The two that matter most: whether Zoom accepts the alias addresses, and whether the registration can be recognised in the participant list also for students signed in to Zoom.
- Zoom's documentation contradicts itself on two points: the daily limit for creating meetings (100 or 300; we plan for 100), and whether the join link is returned with manual approval.
- Deleting Zoom data but keeping attendance after a deauthorization is our reading of Zoom's rule. It needs a legal check.

## Review these files first

1. `docs/decisions/0011-zoom-live-classes.md`: §2, §3, §7, §9, §10
2. `apps/api/src/integrations/meeting/zoom-webhook.ts`
3. `packages/types/src/api/live.ts` and the link tests in `live.test.ts`
4. `packages/types/src/permissions.ts`
5. `packages/types/src/api/attendance.ts`
6. `apps/api/src/integrations/meeting/meeting.provider.ts`
7. `docs/plan/phase-5.md`
