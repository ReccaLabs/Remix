# Phase 5 — execution board (Live classes and attendance)

> Part of the [ReMix development plan](README.md). Scope and exit criteria: [05-roadmap.md → Phase 5](05-roadmap.md#phase-5--live-classes--attendance-weeks-1517). Rules: [ADR 0011](../decisions/0011-zoom-live-classes.md) (Zoom, attendance), [ADR 0008](../decisions/0008-fee-ledger.md) (the only unlock rule), [ADR 0012](../decisions/0012-background-jobs.md) (jobs).

## Scope

LIV-01…07 · LIV-09 · ATT-01…03 · SET-04 · the absent SMS · admin Live 10a–10f · Student Live 5a–5c · the Zoom card of Integrations 13a. Deferred: LIV-08 recordings and ATT-04 QR (R1s; the ADR says how they fit), ATT-05 reports (Phase 6).

## Tracks

Same way of working as Phase 4: one worktree and one PR per track, contracts first, reports in `docs/plan/reports/p5-<track>.md`. At most two tracks at once. Migration numbers are fixed here so parallel tracks never collide (0032 is used by 4-S).

| # | Track | Model | Review | Migrations | Delivers |
| --- | --- | --- | --- | --- | --- |
| 5-0 | Contracts + ADR | lead | owner | — | ADR 0011, `live.ts`, `attendance.ts`, `zoom.ts`, permissions, `MeetingProvider` and its mock |
| 5-A | Attendance records | Opus | lead (RLS) | 0033–0034 | `class_sessions`, `attendance`, `attendance_settings`; open a session from the timetable, register, mark, close, settings (ATT-01, ATT-02). API first, the tablet screen once it is designed |
| 5-B | Zoom connection | Opus | lead line by line | 0035–0036 | Zoom adapter for OAuth, connect, callback, token refresh, disconnect, webhook address with validation and deauthorization, card 13a and explainer 10a (LIV-01, LIV-09, SET-04) |
| 5-C | Schedule + registrants | Opus | lead line by line | 0037–0038 | schedule, repeat, change, cancel, host link, registrant sync on payment and sweep, sealed links, the **join API**; admin 10b, 10c, 10e, 10f (LIV-02, LIV-03, API of LIV-04 and 05) |
| 5-D | Student Live tab | Sonnet | lead (access rule) | — | 5a–5c, confirm sheet, join from web and phone (LIV-04, LIV-05) |
| 5-E | Attendance from Zoom | Opus | lead line by line | 0039–0040 | participant events, final list, statuses, absent SMS, session detail 10d with CSV, "Present today" and absent list (LIV-06, LIV-07, ATT-03) |
| 5-G | Journeys | Sonnet | report + CI | — | J-07 on the mock, J-05's join-link step, 360 px check |
| 5-S | Security review | Opus | — | 0041 | OAuth, tokens, webhook, join link, SMS (two-reviewer rule) |

Order: (5-A ∥ 5-B) → 5-C → (5-D ∥ 5-E) → 5-G → 5-S.

### Changes to the planned split, and why

- **5-A also builds `class_sessions`.** The architecture names this table but the code only has the weekly `class_schedules`. Attendance, live classes and "Present today" all hang on it, so it comes first.
- **The join API moved from 5-D to 5-C.** Creating, storing and giving out the join link is one security decision and should be written and reviewed in one place. 5-D is then only a screen.
- **The webhook address is built in 5-B**, because deauthorization and Zoom's address validation belong to the connection. 5-E adds the participant events to it.
- **5-A and 5-B can run side by side:** they share no table or module. Both add to the isolation catalog and module list, which are small merges. 5-D and 5-E can run side by side too: student pages against admin pages and jobs. 5-C needs both 5-A and 5-B and runs alone.

### Notes for the tracks

- Teachers reach only their own classes: pass the permission, `visibleClassIds(tx, session, 'live.read')` and so on. `DashboardService` still calls it **without** a permission; 5-E must pass `attendance.read` for the new figures, or a teacher who is also a cashier sees every class.
- `canAccess` stays the only rule. Do not store its answer.
- The CSV of 10d is made from the register. Cells that start with `=`, `+`, `-`, `@`, tab or return need a guard against spreadsheet formulas; student names are typed by people.
- Design 10c has switches for "auto-register" and "lock names". They are statements, not options: without registration nobody could join, and the name setting lives in Zoom. "Save recording" stays hidden until LIV-08.
- Event fixtures have the shape from Zoom's documentation with invented values. Name them `documented-*.json` and do not call them recorded.
- `test.fixme('J-05 (Phase 5) …')` in `e2e/tests/locked-months.spec.ts` becomes a real test in 5-G.

## Exit criteria (from the roadmap)

- [ ] J-07 green against a real Zoom test account in staging
- [ ] Registrants added automatically when a student pays before class start
- [ ] Attendance statuses (present/late/left early/absent) correct against a recorded webhook fixture set
- [ ] Token refresh + disconnect + deauthorization handled

## Needs the owner

- **Review of ADR 0011**, above all: one Zoom account per institute, late before left early, absences only after Zoom's final list, manual marking wins, SMS held back when somebody was not recognised.
- **A Zoom Marketplace app** (development credentials first) and a **Zoom Pro test account** with a second Zoom user to act as a student. Steps and settings: [report of 5-0](reports/p5-0-contracts.md#zoom-marketplace-app). 5-A to 5-G run on the mock without it; the exit criteria do not.
- **The Marketplace review has not been submitted.** The roadmap planned it for week 1 and its fallback, a development app for pilots, does not hold: an unpublished app works only inside our own Zoom account unless Zoom approves it as a [beta app](https://developers.zoom.us/docs/distribute/sharing-private-and-beta-apps/). Plan for this before the pilot.
- **DNS:** one subdomain with a null MX record for the registrant aliases, and domain verification for Zoom.
- **Privacy policy:** name Zoom as a recipient of student names and numbers; have the deletion rule of ADR 0011 §2 checked.
- **Designs** for the screens below.
- A Sinhala and Tamil text for the absent SMS, written by a native speaker.
- A second reviewer for 5-S.

## Not designed yet

What each screen must show. 5-A and 5-E can build their API without them.

| Screen | Needed by | Must show |
| --- | --- | --- |
| **Manual marking on a tablet** (class detail → Attendance) | 5-A | Class, date, time and hall; choose another date. Counters present / late / absent / not marked. Search by name or number. One row per student with large Present, Late and Absent buttons (at least 44 px, word and colour), photo-free. Fee status as a small word, so the teacher can send somebody to the counter. Online students already filled in by Zoom, with the source and "use Zoom's value". Undo. Saving, saved and **not saved** (weak network). "Mark the rest absent and finish", with the number of students and whether SMS will go out. Finished state with who and when; changing it afterwards. Empty class. Holds 300 students |
| **Absent list** (from "Absent list →" on the dashboard) | 5-E | Date picker, today first. Grouped by class: student, number, class, status of the parent SMS (sent, waiting, no number, SMS off, no balance, failed). Call button for the guardian. Classes whose register is still open or where Zoom has not answered, clearly apart, so nobody reads "0 absent" as good news. Filter by class. Phone layout |
| **Attendance page** in the sidebar | 5-E | Today's and past sessions of all visible classes with expected, present, absent and "register open". Entry to the two screens above |
| Attendance settings | 5-A | Late after … minutes, left early below … %, absent SMS on/off with the cost per SMS and the wallet balance |
| Zoom connection states | 5-B | Returning from Zoom (working), refused or cancelled, state expired, free Zoom plan, already connected to another institute, **needs reconnecting**, disconnect dialog with the number of upcoming classes, the step "switch off renaming in Zoom" |
| Change and cancel a class | 5-C | New date and time, length; cancel this date or this and all later ones; reason; students see "Cancelled" |
| More students than seats | 5-C | "180 invited, your Zoom plan holds 100" in the schedule dialog and on the class |
| Session detail without a final list | 5-E | "Waiting for Zoom", "Zoom did not answer, mark by hand", "3 people were not recognised, SMS are waiting" with the button to release them |
| Student: extra states | 5-D | Cancelled, moved to another time, "getting your link ready", Zoom not available |

## Status

| Track | Status |
| --- | --- |
| 5-0 Contracts + ADR | built, waiting for the owner's review ([report](reports/p5-0-contracts.md)) |
| 5-A Attendance records | API built on `feat/p5-a-attendance`, waiting for review; no screen ([report](reports/p5-a-attendance.md)) |
| 5-B Zoom connection | built on `feat/p5-b-zoom` on the mock, waiting for review; never run against Zoom ([report](reports/p5-b-zoom.md)) |
| 5-C Schedule + registrants | built on `feat/p5-c-schedule` on the mock, waiting for review; never run against Zoom ([report](reports/p5-c-schedule.md)) |
| 5-D Student Live tab | built on `feat/p5-d-student-live` on the mock, waiting for review; never run against Zoom; **not yet tested on a phone or by the owner**; no "moved" state ([report](reports/p5-d-student-live.md)) |
| 5-E Attendance from Zoom | not started |
| 5-G Journeys | not started |
| 5-S Security review | not started |
