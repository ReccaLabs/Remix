# Track 4-E: student class page and lesson player

LES-06, 07 and 08, and the "Continue watching" card of LES-09, from `Student Classes.dc.html` 3a–3e and `Lesson Player.dc.html` 4a–4c. Rules: [ADR 0010](../../decisions/0010-protected-video.md).

## Built

- **Class page** `/app/classes/<id>`: month tabs, video lessons with watched progress, tutes. A locked month shows the lesson titles and "Pay LKR X to unlock", but nothing opens. Free lessons open in every month.
- **Lesson page** `/app/lessons/<id>`: player, teacher notes, tute download, "Mark as done" with undo, and the other lessons of the month. An unpaid lesson shows only that it is locked, without its title.
- **Player**: the student number and masked phone number move over the video. Our own full screen button keeps them on top. It starts at the last position and saves the position while the student watches.
- **YouTube lessons**: nothing loads from YouTube before the student presses play.
- **Links**: "Open class" on the class cards, class links on the home page, and the "Continue watching" card.
- **API**: one new field, `feeCents`, on the student's month list, for the pay button. No migration and no new dependency.

The student pages moved into two folders that do not change any address: `(portal)` with the menu, and `(player)` for the lesson page. Both use the same student check, `components/portal/student-gate.tsx`.

## New setting

`VIDEO_PLAYER_ORIGIN` (web). Production: `https://player.mediadelivery.net`. If it is wrong, the browser blocks the player.

## Security

- `frame-src` is open on `/app/lessons/<id>` only, for the player and `https://www.youtube-nocookie.com`. Every other page keeps `'none'`. The policy comes with a full page load, so links to and from a lesson are plain `<a>` elements, never `next/link`.
- The browser asks for the playback pass. It is never in the HTML. The player asks for a new one when the old one runs out, by its own timer, so a phone with a wrong clock does not ask in a loop.
- The iframe has no full screen or picture-in-picture permission, because the video would then play without the watermark.
- Messages from the player count only when they come from that iframe and its exact origin.
- The watermark is drawn by the page. Somebody who changes the page in developer tools can remove it. It discourages sharing; it does not make it impossible.

## Different from the design

- The pay button sits in the notice at the top, not fixed to the bottom of the phone.
- Month tabs always show the year. There are no class covers or video thumbnails, because no data exists for them.
- "Join this class" tells the student to ask the institute. Students cannot enrol themselves.
- Live sessions on the class page belong to Phase 5.
- Quality and speed are the player's own controls.
- "Downloading is disabled" became "The video can't be downloaded", because a PDF download can stand beside it.

## Known limits

- In local development nothing answers at the mock player address, so the video area stays empty.
- SeaweedFS ignores the `attachment` header that the API signs, so locally a tute opens in the browser instead of downloading. R2 should use the header (not tried yet). The journey test puts the signed header back; the file itself is real.
- `apps/web/test/mock-api.mjs` does not know lessons.

## Tests

- `apps/web/src/lib/learn.test.ts`, `player-bridge.test.ts`, `src/server/learn.test.ts`: pass lifetime, positions, messages from a wrong origin, errors
- `apps/web/src/components/learn/*.test.tsx`: player, saving, watermark, full screen, locked and free states, axe
- CSP, proxy and settings tests: `frame-src` on lesson pages and on no other page
- `apps/api/test/integration/lessons.int.test.ts`: `feeCents`; a free lesson is 404 for a student of another institute
- `e2e/tests/student-lessons.spec.ts` on desktop and phone: see `e2e/README.md`

## Gates

Run on 1 Jan 2027:

| Gate | Result |
| --- | --- |
| `pnpm lint`, `pnpm typecheck`, `pnpm build` | pass |
| `pnpm test` | types 159, site 77, ui 58, db 582, web 579, api 1182 passed, S3 and Valkey tests included |
| Playwright journeys, desktop and phone, installed Chrome, fresh database | 64 passed, 2 skipped (the later half of J-05) |

The journeys `bank-slips` and `locked-months` failed once, on a database that was first used on 31 December and again on 1 January: they add this month and the next one, so a new month leaves a third open month. On a fresh database they pass. Use a fresh database when the month changes.

By eye: home, class page (paid and locked) and lesson page (video, YouTube and locked) at 360, 390, 768 and 1440 px.

## Not done

- **Not tried with a real Bunny player.** Its events, the `t` and `autoplay` parameters, and how its own full screen button behaves without the permission come from its documentation. Check these first when the test library exists.
- Not tried on a real phone. iPhones have no full screen for page elements, so the player fills the page there; that needs a look. Not tried over throttled 3G.
- A class with several months, and the "Join this class" card, were tested as components only, not looked at in a browser.
- J-05 and J-06 (4-G), the security review (4-S) and the lead's review.

## Review these files first

1. `apps/web/src/lib/security-headers.ts` and `apps/web/src/proxy.ts`
2. `apps/web/src/components/learn/video-player.tsx` and `apps/web/src/lib/player-bridge.ts`
3. `apps/web/src/components/portal/student-gate.tsx` and `apps/web/src/server/learn.ts`
