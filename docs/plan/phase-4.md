# Phase 4 — execution board (Lessons)

> Part of the [ReMix development plan](README.md). Scope and exit criteria: [05-roadmap.md → Phase 4](05-roadmap.md#phase-4--learning-weeks-1214). Rules: [ADR 0010](../decisions/0010-protected-video.md) (video), [ADR 0009](../decisions/0009-file-storage.md) (files), [ADR 0008](../decisions/0008-fee-ledger.md) (the only unlock rule).

## Scope

LES-01…09 · LES-11 · admin Lessons 9a–9e · Lesson Player 4a–4c · Student Classes 3a–3e. LES-10 (PDF watermark) was built with 4-C. Deferred: LES-12 own Bunny account (R2), anonymous free previews on the public site (WEB-01, Phase 6).

## Tracks

Same way of working as Phase 3: one worktree and one PR per track, contracts first, reports in `docs/plan/reports/p4-<track>.md`. At most two tracks at once. Migration numbers are fixed here so parallel tracks never collide.

| # | Track | Model | Review | Migrations | Delivers |
| --- | --- | --- | --- | --- | --- |
| 4-0 | Contracts + ADR | lead | owner | — | ADR 0010, `packages/types/src/api/lessons.ts`, endpoints, `lessons.*` permissions |
| 4-A | Lessons core | Opus | lead (access rule) | 0025–0026 | `lessons` table + RLS, admin list/create/edit/delete, YouTube lessons, release time, student month list and lesson detail behind `canAccess` (LES-01, 03, 05; API of 07, 08) |
| 4-B | Bunny video | Opus | lead line by line | 0027 | Bunny adapter, TUS upload, signed webhook, stuck-video job, playback token, delete job (LES-02, API of 06) |
| 4-C | Tutes | Opus | lead (uploads) | 0028–0029 | PDF uploads ≤ 50 MB, magic-byte check, attach to a lesson, signed download (LES-04), watermarked student copy (LES-10) |
| 4-D | Admin UI | Sonnet | report + CI | — | Lessons 9a–9e with upload progress |
| 4-E | Student UI | Sonnet | lead (CSP) | — | class page, player, watermark, locked month, free preview (LES-06, 07, 08) |
| 4-F | Progress + usage | Sonnet | lead (RLS) | 0030–0031 | resume, mark as done, continue watching, view counts, GB per tenant per day (LES-09, 11) |
| 4-G | Journeys | Sonnet | report + CI | — | J-05 extended, J-06, 360 px check |
| 4-S | Security review | Opus | — | 0032 | playback tokens, webhook, uploads, access rule (two-reviewer rule) |

Order: 4-A → (4-B ∥ 4-C) → (4-D ∥ 4-F) → 4-E → 4-G → 4-S.

## Exit criteria (from the roadmap)

- [ ] J-06 green with real Bunny in staging (test library), token auth and referrer lock on
- [x] An unpaid student cannot get a playback token or tute URL from the API (J-05 extended; `e2e/tests/locked-months.spec.ts`, 1 Jan 2027)
- [ ] Player works at 360 px on a low-end Android over throttled 3G (manual test recorded)
- [ ] GB delivered tracked per tenant per day

## Needs the owner

- A Bunny Stream account with a **test** and a **production** library: library id, API key, read-only API key and token key, set as environment secrets (`BUNNY_STREAM_*`, see `apps/api/.env.example`). For GB per institute: logging switched on for the library's pull zone, and the account API key for the worker only (`BUNNY_LOGS_*`). Everything before J-06 on staging runs on the mock provider.
- In that library, before go-live: embed token authentication, **CDN token authentication on the pull zone** (the embed token does not protect the video files themselves), and the referrer lock. Then check that a direct `playlist.m3u8` address is refused.
- A decision on the storage limit per institute: what counts, what happens on the Lite plan, and what the teacher sees.
- A second reviewer for 4-S.

## Status

| Track | Status |
| --- | --- |
| 4-0 Contracts + ADR | built, waiting for the owner's review |
| 4-A Lessons core | built, waiting for review ([report](reports/p4-a-lessons-core.md)) |
| 4-B Bunny video | built on the mock provider, waiting for review and a Bunny test library ([report](reports/p4-b-bunny-video.md)) |
| 4-C Tutes | built, API only, waiting for review ([report](reports/p4-c-pdf-tutes.md)) |
| 4-D Admin UI | built, waiting for review ([report](reports/p4-d-lessons-ui.md)) |
| 4-F Progress + usage | built, waiting for review; GB needs Bunny's logs switched on ([report](reports/p4-f-progress-usage.md)) |
| 4-E Student UI | built on the mock player, waiting for review and a check with the real Bunny player ([report](reports/p4-e-student-lessons.md)) |
| 4-G Journeys | built: J-05 extended, J-06 on the mock provider, 360 px check; waiting for review. J-06 with real Bunny and the test on a real phone are open ([report](reports/p4-g-journeys.md)) |
| 4-S | code review and fixes done, and the full tests, builds and journeys pass with `main` merged in; a person still has to review it. Two Bunny settings must be proven before go-live, and there is no storage limit yet ([report](reports/p4-s-security-review.md)) |
