# Track 4-G: lesson journeys and the 360 px check

J-05 (lesson part), J-06, and every student and admin Lessons page at 360 px. Rules: [ADR 0008](../../decisions/0008-fee-ledger.md) §3 and [ADR 0010](../../decisions/0010-protected-video.md).

## Built

- **J-05, lesson part** (`e2e/tests/locked-months.spec.ts`), at API level. One paid lesson with a tute in a locked month:

  | Who | Playback pass, tute, saving progress |
  | --- | --- |
  | Student of the class, not paid | 403 `PAYMENT_REQUIRED`, all three |
  | The same student after payment | 200, all three; the tute is a real PDF |
  | The same student after the reversal | 403 `PAYMENT_REQUIRED`, all three |
  | Student of another institute | 404, before and after the payment |
  | Visitor who is not logged in | 401, before and after the payment |

  Refused answers carry no link, token, notes or file name, and a refused position is not stored. To be sure that the test can fail, the access rule was switched off in a throwaway build: the test failed at the first request. The Zoom part stays `test.fixme` for Phase 5.
- **J-06** (`e2e/tests/video-lesson.spec.ts`): the teacher uploads a video on the admin screen; the list shows Processing and students do not see the lesson; a webhook with a wrong signature is refused and changes nothing; the signed webhook makes it Ready, and the open list shows that without a reload. A paid student opens it, sees the watermark with their number, watches, leaves, and comes back to the same second.
- **360 px check** (`e2e/tests/phone-360.spec.ts`): 21 student screens and 17 admin Lessons screens, with long titles and file names. Each is checked for width, touch targets and axe.
- **Shared helpers**: `e2e/support/lessons.ts` and `e2e/support/look.ts`. The two older lesson journeys use them too.

## Found and fixed

| Problem | Fix |
| --- | --- |
| Password fields were 42 px high inside their border (student "Me" page, and other forms with the normal size) | 2 px more where the pointer is a finger, `packages/ui/src/forms/control.ts`. Phone number fields use the same frame |
| Admin Lessons: "Clear filters" was 40 px high, "All" 42 px wide | `lessons-toolbar.tsx` |
| Admin lesson panel: "Open on YouTube" was 20 px high | `lesson-editor.tsx` |

All three are covered by the 360 px check, the first also by a unit test. No bug was found in the access rule, the upload or the player.

## Changed in the mock video provider

In local development the mock called a video ready the first time the API asked, so nobody could ever see "Processing". Now it says processing first and ready the next time (`apps/api/src/integrations/video/video.mock.ts`, with a unit test). On a laptop this means: after an upload, press "Check again" once. The mock is never used in production.

## Stricter width check in older journeys

Six journeys compared the page width with `window.innerWidth`. Phone emulation zooms out on a page that is too wide, and that number grows with it: a page 608 px wide passed at 360. They now compare with the real width (bank slips, cash, invoices, student cards, and both older lesson specs). All six pass with it, so no page was too wide.

## Looked at by eye

All pictures of the 360 px check, among them the two that 4-E had not seen in a browser:

- **A class with several months**: the chosen month is scrolled into view, locked months show a lock, the others are reached by swiping.
- **The "join" card** under a free lesson of another class: class name, fee and who to ask.

Two small things were left as they are:

- In the add-lesson form an error such as "Fill this in." stays until the next save, also after the field is filled.
- "Get an SMS code", "Set your password" and "Staff login" on the login page are links inside a sentence. Such links may be smaller than 44 px (WCAG 2.5.5), and the check leaves them out.

## Gates

Run on 1 Jan 2027, on fresh databases:

| Gate | Result |
| --- | --- |
| `pnpm lint`, `pnpm typecheck`, `pnpm build` | pass |
| `pnpm test` | types 159, site 77, ui 59, db 582, web 579, api 1183 passed, S3 and Valkey tests included |
| Playwright journeys, desktop and phone, installed Chrome | 70 passed, 0 failed; 2 skipped (the Zoom part of J-05, once per size). A second phone run on its own database: 36 passed, 1 skipped |

## Not done

- **J-06 with real Bunny on staging.** There is no Bunny account yet, so that exit criterion stays open. The upload host and the player are answered by the test.
- **A real cheap Android phone over slow 3G.** This check used Chrome's phone emulation, without throttling. That exit criterion stays open too.
- iPhone and Safari were not tried.
- CI has not run on this branch. It runs on a pull request.
- The security review (4-S) and the lead's review.

## Review these files first

1. `e2e/tests/locked-months.spec.ts` (the second test)
2. `apps/api/src/integrations/video/video.mock.ts`
3. `packages/ui/src/forms/control.ts`, because it changes password and phone fields on every touch screen
