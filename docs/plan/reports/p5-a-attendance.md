# Track 5-A: class sessions, attendance and manual marking

- **Status:** built, waiting for review. Not approved.
- **Branch:** `feat/p5-a-attendance`, cut from `feat/p5-0-contracts` at `37f1e12`. No PR.
- **Features:** the API of ATT-01 and ATT-02. No screen, no Zoom, no SMS, no absent list, no dashboard change.
- **Contract changes:** none. **New dependencies:** none.

## Built

- Migrations `0033_attendance` (tables) and `0034_attendance_rls` (forced RLS, grants): `class_sessions`, `attendance`, `attendance_settings`.
- `apps/api/src/modules/attendance/`: `openSession`, `classSessions`, `getRegister`, `markAttendance`, `closeRegister`, `getAttendanceSettings`, `updateAttendanceSettings`.
- One row per session and student with an automatic and a manual value; `status` is a generated column (manual first).
- `paidStudentIds` in `modules/fees/access.ts`: the rule of `monthAccess` for a whole class at once.
- One existing test changed: `people.test.ts` deletes attendance rows before its owner-level delete of a student, as it already does for lesson progress. The new foreign key blocks deleting a student with attendance, on purpose. The app never deletes students.

## Security

| Table | `remix_app` may insert | may update |
| --- | --- | --- |
| `class_sessions` | class, start, duration, place | register closed by and at |
| `attendance` | session, student, manual value, by, at | manual value, by, at |
| `attendance_settings` | the three settings | the three settings |

No `DELETE`. Composite foreign keys. Checked by reading the grants, policies and RLS flags back from a migrated database.

- `attendance.read` / `attendance.write` for owner, admin, teacher; teachers only their own classes (the permission is passed to `visibleClassIds`). Settings: `settings.manage`.
- Marking and closing lock the session row.
- Audit: `attendance.mark` for each changed value (old and new status), `attendance.register_close`, `settings.attendance_update`.

## Behaviour the contract does not spell out (please check)

1. **Finishing writes manual absences.** They win over a later Zoom result. In an online or hybrid class, finishing before Zoom's list has arrived would keep those students absent until somebody removes the mark. 5-E has to decide: refuse to finish while the list is awaited, or write these absences differently.
2. Finishing before the class has started answers 409.
3. A register cannot be opened more than 56 days ahead (400). Past dates have no limit beyond the class start date.
4. A cancelled session answers 409 to open, mark and finish, and its totals are zero.
5. Totals are worked out when asked, not stored. A later payment or enrolment changes the numbers of an old register. A student who joins in the middle of a month is also listed on the earlier classes of that month.
6. An unpaid student of an online class is counted only if marked as there; a manual "absent" for them is stored but not counted.
7. Opening a session is not audited.

## Tests

Run on 1 January 2027, Node 24.24.0, own stack `remix-p5a` (Postgres 55532, S3 58433, Valkey 56479), removed afterwards.

| Check | Result |
| --- | --- |
| `pnpm lint`, `pnpm typecheck` | pass |
| `pnpm build` | pass (3 of 3) |
| `packages/db` | 616 passed (includes the isolation cases of the 3 new tables and 7 new constraint tests) |
| `apps/api`, with Valkey and S3 | 1238 passed (includes 24 new integration and 4 new unit tests) |
| `apps/web` · `types` · `site` · `ui` | 579 · 189 · 77 · 59 passed |

Two deliberate breaks showed that the tests can fail: without the permission in `visibleClassIds` the teacher-and-cashier test failed; without the row lock both concurrency tests failed.

## Unproven

- No screen exists, so nothing was tried by a person or in a browser. Playwright was not run.
- CI has not run (no PR). Semgrep, gitleaks and the dependency audit were not run.
- No load or timing test. A register of 2,100 students was finished once in a test.
- Migrations were applied to empty databases only. They add new tables and types and change no existing one.
- Automatic values were written by tests as the owner. Nothing in the app writes them yet.
- No exit criterion of Phase 5 is met by this track.

## For later tracks

- **5-C:** add `series_id` to `class_sessions` (the series table does not exist yet); grant `UPDATE` on the columns it changes; create sessions with the same `on conflict` clause. After a session is moved, `openSession` on the old timetable slot would create a second one: handle that.
- **5-E:** grant the automatic columns and `absent_sms_at`; set `import` and `absentSms`, which are always `none` now; see point 1 above.

## Review these files first

1. `packages/db/migrations/0034_attendance_rls.sql`
2. `apps/api/src/modules/attendance/register.service.ts`
3. `apps/api/src/modules/attendance/sessions.service.ts`
4. `apps/api/src/modules/attendance/roster.ts` and `roster-queries.ts`
5. `apps/api/src/modules/fees/access.ts` (`paidStudentIds`)
6. `apps/api/src/modules/attendance/attendance.controller.ts`
7. `apps/api/test/integration/attendance.int.test.ts`
