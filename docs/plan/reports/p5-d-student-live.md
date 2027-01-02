# Track 5-D: the student Live tab

- **Status:** built on the mock, waiting for review. Not approved. Never run against Zoom. **Not yet tested on a phone or by the owner.**
- **Branch:** `feat/p5-d-student-live`, cut from `origin/feat/p5-c-schedule` at `23feb69` (`origin/main` did not have migrations 0037 and 0038). No PR.
- **Features:** LIV-04, LIV-05 (screens 5a–5c and the confirm sheet). No attendance events, no admin changes.
- **Migrations:** none. **Contract changes:** none. **New dependencies:** none.

## Built

- `/app/live`: the live card, Today, Upcoming and Past classes. Phone cards (5a), desktop rows with past classes on the side (5c).
- The confirm sheet (5b) with the student's name and number, "Open Zoom", "Join in the browser" and Close.
- The page reads itself again when joining opens, when a class starts or ends, each minute while it counts, and when the student comes back to it.
- Files: `apps/web/src/components/my-live/`, `lib/my-live.ts`, `server/my-live.ts`, `messages/en/studentLive.json`. The "coming soon" text left `portal.json`.

## The join link

- Asked for after a press only (`POST /me/live/:id/join`), with the existing `myLive` and `joinLive` API.
- Handed to `window.location.assign`. Not kept in state, the page, our address, storage, cookies or a log. Tests check this; in the local run no server log held it.
- After the press the browser is on Zoom's address, so Zoom's page is in the browser history. That cannot be avoided.
- **How "preparing" was read:** one press asks, waits the seconds the API gives, and asks again, up to 6 times. Closing the sheet stops it. Then it asks the student to press again.

## "Moved to another time" is not built

The list has no "moved" flag, so a moved class shows only its new time. It needs a contract change, which this track was told to report and not make: for example `movedFrom: isoDateTime | null` on `myLiveSessionSchema`. The column `class_sessions.moved_from` already exists. The [board](../phase-5.md#not-designed-yet) lists the state under 5-D, so it is still open.

## States that were not designed

| Where | State |
| --- | --- |
| List | cancelled with reason · join opens later today (disabled button) or on a later day (text) · "Starts in N min" on the live card · "Live now" in the first minute · a past class that was cancelled · each list empty · no classes at all · load error (the existing portal message, which says "your classes") |
| Sheet | asking · getting your link ready · opening Zoom · still not ready · not paid (with "Go to Pay") · not open yet · ended or cancelled · not available any more · Zoom not available · too many tries · no internet |

## Differences from the design

- Recordings are left out (LIV-08 is later). "Past recordings" is "Past classes", with no links.
- "Join in the browser" asks for the same link as "Open Zoom" (ADR 0011 §7). Zoom's page offers the browser.
- Dates read "Sat, Jan 9", as the `en` locale writes them elsewhere in the app.

## Checks

Run on 2 January 2027, Node 24.

| Check | Result |
| --- | --- |
| `pnpm lint`, `pnpm typecheck`, `pnpm build` | pass |
| `pnpm test` | pass: db 680, api 1336 (17 skipped: Valkey and S3), web 632, types 189, site 77, ui 59 |
| `apps/api` with its own Valkey and S3 | 1353 passed (before the last web-only edits) |
| New web tests | 27: each state, the sheet, retries, errors, the refresh, axe in jsdom (no colour contrast) |
| New API tests | 7 in `live.int.test.ts`: paid, free card, unpaid, reversed payment, not in the class, another institute (also a session used on its address), cancelled with reason |

Browser (built-in, own stack `remix-p5d`, ports 3405 and 4405, mock Zoom, seeded student): 360, 390, 768 and 1440 px without sideways scrolling; sheet; link handed over; "getting ready" then opening; Zoom not available; the card turning to "Live now" by itself. Past and hall rows were put in with SQL. The stack was removed afterwards.

Not run: Playwright (`pnpm e2e`), CI (no PR), Lighthouse and the bundle-size check, a screen reader.

A second session checked the branch later that day: code read again, one access test added (two students of a class get different links), one unused message removed, then `pnpm turbo run lint typecheck test build --force` passed (api tests that need a separate Valkey or S3 were skipped). The browser check was not repeated.

## Unproven and known gaps

- **Manual testing is still to do.** On 2 January 2027 a link for a phone on the same Wi-Fi did not work for the owner (cause not looked into); testing was put off.

- **Nothing has talked to Zoom.** Opening the Zoom app from a phone is untested. The link is opened after a request returns, not directly from the press, so iPhone or Android may show Zoom's web page first instead of the app. Check on real phones.
- "Live now" goes by the clock. The page does not know whether the teacher has started the meeting, and `inside` is null until 5-E, so no "186 joined".
- An unpaid class of a later month says "Pay … fee to join" even before that month's fee exists, and the Pay page then has nothing for it. The list does not say whether there is a fee to pay.
- The API lists a class without a Zoom meeting only when it is a hall class, and a hall class only when a session exists for the day (5-C gap). An online class with no meeting is not in the list at all.

## Review these files first

1. `apps/web/src/components/my-live/join-class.tsx`
2. `apps/web/src/components/my-live/live-board.tsx`
3. `apps/web/src/lib/my-live.ts` and `components/my-live/live-refresh.tsx`
4. `apps/api/test/integration/live.int.test.ts` (the new block)
