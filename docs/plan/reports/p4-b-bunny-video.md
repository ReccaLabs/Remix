# Track 4-B: Bunny video

LES-02 and the API of LES-06. No UI in this track. Rules: [ADR 0010](../../decisions/0010-protected-video.md) §3–4.

**Nothing here has talked to the real Bunny yet.** There is no account. The adapter follows Bunny's published documentation and is tested against canned answers; everything else runs on the mock provider.

## Built

- **Upload**: `POST /admin/lessons/video` creates the video in the institute's own folder and returns signed upload headers for that one video, valid for one hour. `…/video/upload` signs again for the same lesson, only while it is still uploading. If anything fails half way, neither a lesson nor a video is left behind.
- **Webhook**: `POST /api/v1/webhooks/bunny`, one address for the platform. The signature is checked over the raw bytes before parsing. The content is a hint: a job asks Bunny for the real state.
- **Jobs** (`videos` queue): re-read after a webhook, delete the video of a deleted lesson, and a sweep every ten minutes for whatever was lost.
- **Playback**: `POST /me/lessons/:id/playback` runs the same access check as the lesson itself and returns the player address, its expiry and the watermark (`BR-1042 · 077 xxx 4521`). `POST /admin/lessons/:id/playback` is the staff preview.
- **Migration 0027**: `lesson_videos`, `tenant_settings.video_collection_id`, `video_tenants()`.
- **Config**: `BUNNY_STREAM_*`, all four or none. Without them, production refuses every video call; the mock can never run there.

## Decisions worth a look

- A playback token lasts the lesson length plus 30 minutes, at most two hours. After a reversal, a token that was already issued works until it expires.
- A ready lesson never goes back to "processing". It only fails when Bunny no longer has the video.
- An upload that has not arrived after 48 hours becomes `failed`.
- Deleting a lesson deletes the video at Bunny within seconds. There is no undo.
- `lesson_videos` has RLS enabled but not forced, because the webhook lookup must read it before a tenant is known. `lessons` stays forced. The catalog test lists this exception with its reason.
- `VideoProvider` lost its `idempotencyKey`: Bunny cannot honour one, so the interface no longer promises it.

## Known limits

- The sweep covers active, trial and past-due institutes. Videos deleted by an institute that is then suspended wait until it is active again.
- If the API stops between creating the video and saving the lesson, an empty video stays at Bunny. It costs nothing, but nobody removes it.
- Nothing limits the file size or an institute's total storage yet.

## Tests

- `apps/api/src/integrations/video/bunny.provider.test.ts`: signatures against values computed outside the code base, status mapping, outages, config
- `apps/api/src/modules/lessons/playback.test.ts`: token lifetime, watermark, status rules
- `apps/api/test/integration/lesson-videos.int.test.ts`: roles, teacher scope, other institutes, forged and repeated webhooks, lost jobs, unpaid and reversed payments
- `packages/db/test/lessons.test.ts` and the generated isolation suite

## Gates

Run uncached on 31 Dec 2026:

| Gate | Result |
| --- | --- |
| `pnpm lint`, `pnpm typecheck`, `pnpm build` | pass |
| `pnpm test` | types 155, site 77, ui 58, db 536, web 480, api 1132 passed; 3 S3 tests skipped there |
| S3 storage tests, against a temporary SeaweedFS | 3 passed |
| Built worker on a temporary Valkey and database | the scheduled sweep ran for both active institutes, no failed jobs |
| Playwright journeys, desktop and phone, installed Chrome | 60 passed, 2 skipped |

The journeys cover the existing screens only. No journey touches lessons yet.

## Before production

1. A Bunny test library with token authentication on, direct and MP4 access off, and referrers limited to the tenant hosts. Set the webhook address and the four variables.
2. Upload, play and delete one real video on local staging. Check that Bunny accepts the upload headers and that an expired player address is refused.
3. The lead's line-by-line review.

## Not done

- No screens: upload progress is 4-D, the player and moving watermark are 4-E. Both need new CSP entries for Bunny.
- Resume position and usage are 4-F. Journey J-06 is 4-G.

## Review these files first

1. `apps/api/src/integrations/video/bunny-signing.ts`
2. `apps/api/src/modules/lessons/my-lessons.service.ts` (`watchable`, `playback`)
3. `packages/db/migrations/0027_lesson_videos.sql`
4. `apps/api/src/modules/lessons/video-lessons.controller.ts` (webhook)
5. `apps/api/src/modules/lessons/video-jobs.ts`
