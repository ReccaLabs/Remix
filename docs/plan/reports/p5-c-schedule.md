# Track 5-C: schedule and registrants

- **Status:** built on the mock, waiting for review. Not approved. Never run against Zoom.
- **Branch:** `feat/p5-c-schedule`, cut from `origin/feat/p5-b-zoom` at `e873ee1` (`origin/main` did not have migrations 0034 and 0036). No PR.
- **Features:** LIV-02, LIV-03, the API of LIV-04 and LIV-05. No student Live tab, no attendance events from Zoom.
- **Contract changes:** none. **New dependencies:** none.

## Built

- Migrations `0037_live` and `0038_live_rls`: `session_series`, `live_sessions`, `live_registrants`, `class_sessions.series_id` and `moved_from`, a trigger that keeps "cancelled" final, and `zoom_live_tenants()`.
- `integrations/meeting/zoom-meetings.ts`: create, change, delete and read a meeting; add and remove a registrant. Tokens only from `ZoomTokenService`.
- `modules/live/`: schedule, weekly repeat, change, cancel, host link, student list, join API, registrant sync, sealed links, jobs (sweep every 10 minutes, daily at 04:20 Colombo) and the payment hook.
- 5-B follow-ups: `upcomingZoomClasses()` counts, and disconnect deletes upcoming meetings.
- Attendance: opening the old timetable slot of a moved class finds the moved session.
- Web: `/admin/live` (10b table, 10e cards on a phone), schedule dialog (10c, bottom sheet 10f on a phone), `/admin/live/[id]` with host button, change and cancel.

## Checks

Run on 2 January 2027, Node 24, own compose project `remix-p5c`.

| Check | Result |
| --- | --- |
| `pnpm lint`, `pnpm typecheck` | pass |
| `pnpm test` | pass: db 680, api 1329 (17 skipped), web 605, types 189, site 77, ui 59 |
| `pnpm build` | pass |
| New tests | `live.int.test.ts` 45, `zoom-meetings.test.ts` 13, db `live.test.ts` 6, web 12 |
| Browser, local, mock Zoom | as owner: connect, schedule weekly, meeting made by the worker, next week's date, detail, cancel dialog, cancel one date; desktop and 375 px |

Not run: Playwright journeys (`pnpm e2e`). Not tried in a browser: "Start in Zoom" and "Change time" (component and API tests only), teacher login, 768 and 1024 px, any class with paid students.

Changed existing tests:

- `packages/db/test/attendance.test.ts`: a session's time, length and status may now change; class and place still may not.
- `packages/db/test/people.test.ts`: removes registrations before it deletes a student.
- `apps/api/test/integration/import-worker.int.test.ts`: the `live` queue is in the list.
- `apps/api/test/integration/zoom.int.test.ts`: the renewal test and the connection helper read only their own institutes (the database is shared with the new test file).

## Security

| Table | `remix_app` may insert | may update | may delete |
| --- | --- | --- | --- |
| `session_series` | tenant, class, weekday, time, length, first and last date, creator | last date | no |
| `live_sessions` | tenant, session, creator | meeting fields, cancel reason | no |
| `live_registrants` | tenant, live class, student, registration, alias, sealed link, state | registration, alias, sealed link, state | no |
| `class_sessions` (new) | `series_id` | start, length, status, `moved_from`, `series_id` | no |

- All three new tables have forced RLS. `remix_readonly` cannot read the sealed link or the alias.
- No column holds a host link. It is asked from Zoom on each click, returned once with `no-store`, limited to 30 per hour per person, and refused to support sessions.
- A join link is sealed and bound to its live class, student and registration. The join API asks `canAccess` at that moment; the answer is not stored.
- Zoom errors carry an operation and a reason only. Job payloads carry ids only. Tests check logs, audit rows and jobs for links.

## Review first

1. `packages/db/migrations/0038_live_rls.sql`
2. `apps/api/src/modules/live/my-live.service.ts` (join) and `live-link.ts`
3. `apps/api/src/modules/live/live-sync.service.ts`
4. `apps/api/src/integrations/meeting/zoom-meetings.ts`
5. `apps/api/src/modules/zoom/zoom-connection.service.ts` (disconnect)
6. `apps/api/src/modules/live/live.service.ts` (`start`, scope of teachers)

## Decisions to check

1. The meeting calls are a class of their own (`ZoomMeetings`), not methods of `ZoomProvider`: inside it they would make a dependency cycle with `ZoomTokenService`.
2. Meetings and registrations are made 14 days ahead. Sessions of a weekly repeat exist 8 weeks ahead.
3. There is no hook for a reversed payment. The join API refuses at once; the sweep removes the registration within 10 minutes for classes in the next 24 hours, otherwise within a day.
4. The design's three switches (register paid students, lock names, save recording) are not switches. Registration is always on, ReMix cannot lock names, and recording is out of scope. One sentence says what happens.
5. No SMS on cancel or change.

## Unproven and known gaps

- Every Zoom request and response shape comes from Zoom's documentation. Nothing has called Zoom. Check first: a registrant gets a `join_url` with `auto_approve`, and no mail goes out.
- The owner must add a null MX record for `nomail.remix.lk` before real registrations.
- The plan asks for the "more students than seats" warning in the schedule dialog **and** on the class. It is only on the class: the contracts give no paid count before a class exists.
- `inside` is always null until 5-E, so 10b shows "Live now" without a number.
- A hall class appears in the student list only if a session row exists for that day.
- The student "past" list covers 60 days and at most 50 classes.
- Scheduling and disconnect take an advisory lock per institute; many at once would hold database connections. Not load tested.

## States that were not designed

| Where | State |
| --- | --- |
| List | empty (this week, next week, past) · needs reconnecting · not connected but classes exist · Zoom meeting failed · load error · pages |
| Schedule | no online or hybrid class · field errors · overlapping class · last date of a weekly repeat |
| Class page | meeting pending, being made, ready, failed, not connected · more students than seats · cancelled · ended · change dialog · cancel dialog with "this" or "this and all later" and a reason · start errors |
