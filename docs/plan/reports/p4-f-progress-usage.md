# Track 4-F: watch progress and video usage

LES-09 and LES-11. Rules: [ADR 0010](../../decisions/0010-protected-video.md) §5.

## Built

- **Progress**: `PUT /me/lessons/:id/progress` saves the position, "Mark as done" and its undo. It runs the same access check as watching, so an unpaid student can neither save nor count as a viewer. The class page and lesson answers now include `progress`.
- **Continue watching**: `GET /me/continue-watching` returns the latest unfinished video the student may still open.
- **Views**: one per student who started the lesson, however often they come back. Shown on `/admin/lessons`, in the table and in the phone cards.
- **Video GB**: a job at 02:30 (Colombo) writes each institute's delivered and stored bytes for the day before. `GET /admin/usage/video` adds up the month. `/admin/lessons` shows "212 GB video this month, counted up to 14 Oct".
- **Migrations 0030–0031**: `lesson_progress`, `usage_daily`, both with forced RLS and column grants.
- **Permission** `usage.read`: owners and admins. Teachers do not see the figure, because it covers every class.

## Bunny does not report GB per video

The plan said "from Bunny statistics". Its Stream API has views and watch time, but no bytes. The exact numbers are in the CDN logs, so the job reads those.

- Logging must be switched on for the library's pull zone.
- The logs accept only the **account's own API key**, which can do anything in the Bunny account. It belongs in the worker's environment only.
- Logs are kept for 3 days. If the worker is down longer than that, those days stay "not measured".

## Decisions worth a look

- "Not measured" and "0 GB" are different. Without log access the line shows only the number of lessons.
- The position is what the browser reports. It must never decide anything about money or attendance.
- A YouTube lesson can be started and marked done, but has no position.
- A finished video leaves "continue watching". Undoing the mark brings it back.

## Not done

- No allowance ("of 500 GB"). It is 20 GB per *active* student, and active students are not counted until platform billing exists.
- The storage total is recorded and returned by the API, but no screen shows it. That is the Integrations page (13a).
- The player, "Mark as done" and the home card are screens of 4-E.
- The log reader follows Bunny's published format and is tested against canned answers. It has never talked to Bunny.
- Nobody but the author has reviewed this.

## Tests

- `apps/api/test/integration/lesson-progress.int.test.ts`: every role, both institutes, unpaid, reversed, deleted and unreleased lessons, two reports at once, the nightly job
- `apps/api/src/integrations/video/bunny-logs.test.ts`: pages, hours, busy service, broken answers, no key in errors
- `packages/db/test/lessons.test.ts` and the generated isolation suite for both tables
- Web tests for views and GB rounding

## Gates

Run on 31 Dec 2026:

| Gate | Result |
| --- | --- |
| `pnpm lint`, `pnpm typecheck`, `pnpm build` | pass |
| `pnpm test` | types 159, site 77, ui 58, db 582, web 525, api 1181 passed, S3 and Valkey tests included |
| Playwright journeys, desktop and phone, installed Chrome | 62 passed, 2 skipped |

## Review these files first

1. `packages/db/migrations/0031_lesson_progress_usage_rls.sql`
2. `apps/api/src/modules/lessons/progress.service.ts`
3. `apps/api/src/modules/lessons/video-usage.ts`
4. `apps/api/src/integrations/video/bunny-logs.ts`
