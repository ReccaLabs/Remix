# 0010 — Lessons and protected video: Bunny Stream, access rule, playback tokens

- **Status:** Accepted · 2026-12-31
- **Settles:** [roadmap §6](../plan/05-roadmap.md#6-decision-backlog-adrs) item 0010; LES-01…09 and LES-11; the `VideoProvider` row of [03-architecture](../plan/03-architecture.md).

## Context

Teachers sell monthly access to recorded lessons. A lesson must play on a cheap phone, only for students who paid for that month, and be unattractive to re-share. Video must never pass through our servers (bandwidth), and an upload over a weak connection must resume.

## Decision

### 1. Lessons

A `lessons` row belongs to one class and one billing month. It has a source and an access rule:

| Source | Stored | Who can watch |
| --- | --- | --- |
| `video` | Bunny video id | `paid` (that class and month) or `free` |
| `youtube` | the 11-character YouTube id, never a URL | `free` only, enforced by a DB check: YouTube cannot be protected |
| `pdf` | a tute file ([ADR 0009](0009-file-storage.md)) | `paid` or `free` |

- Stored status is `uploading → processing → ready`, or `failed`. YouTube lessons are `ready` at once. "Scheduled" is **derived** (`ready` and `release_at` in the future), so no job has to flip it on time.
- Students see a lesson only when it is `ready`, released and not deleted. The release time applies to free lessons too.
- Deleting is a soft delete. The provider video is removed by a job.

### 2. Who may watch

- `free`: any signed-in student of the tenant. Anonymous previews on the public site come with WEB-01 (Phase 6).
- `paid`: only when `canAccess(student, class, month)` from [ADR 0008](0008-fee-ledger.md) is true. There is no second rule and no cached "unlocked" flag, so a reversal locks the lesson at the next request.
- A student in the class sees the **titles** of a locked month they were enrolled in (that is what the "Pay to unlock" screen shows). The locked response carries no video id, YouTube id, notes or file.
- A missing lesson, another tenant's lesson, an unreleased lesson and a paid lesson of a month the student was not enrolled in all return the same 404. A locked one returns 403 `PAYMENT_REQUIRED`.
- Staff preview needs `lessons.read`; teachers only for their own classes (STF-02).

### 3. Bunny Stream

- One platform library per environment, one **collection per tenant**. BYO accounts are LES-12 (R2).
- **Upload:** the API creates the video, then returns TUS headers whose signature is `SHA256(libraryId + apiKey + expires + videoId)`. The browser uploads straight to Bunny and can resume. The library API key never leaves the API. The signature covers one video id and expires; a long upload asks for a new signature for the *same* lesson.
- **Webhook:** Bunny signs the raw body with HMAC-SHA256 using the library's read-only API key (`X-BunnyStream-Signature`). We compare in constant time over the raw bytes, before parsing. The payload is a hint, not a fact: after a valid signature we **read the video back** from Bunny for status, length and size. The library id must be ours, the tenant is found from our own row, unknown videos return 200 and change nothing, and a replay is a no-op. (Bunny also numbers webhook statuses differently from its video API: 3 is "finished" in one and "transcoding" in the other.)
- `lesson_videos` holds one row per provider video: tenant, size, and when it was removed at Bunny. `video_tenants(video_id)` is the only lookup without a tenant; it returns tenant ids and nothing else. That is why this table has RLS enabled but not forced, like `tenant_domains`, while `lessons` stays forced.
- Work runs on the `videos` queue ([ADR 0012](0012-background-jobs.md)): `sync` after a webhook, `remove` after a lesson is deleted, and a `sweep` every ten minutes that re-reads videos without news and removes what a lost job left. An upload that has not arrived after 48 hours becomes `failed`.
- A `ready` lesson stays ready unless its video no longer exists: a late or out-of-order answer must not take a lesson away from students.

### 4. Playback

- `POST /me/lessons/:id/playback` runs the access check and returns the embed URL with `token = SHA256(tokenKey + videoId + expires)`. It is a POST because it issues a credential, so it is never cached, prefetched or logged with a token.
- Tokens live **≤ 2 h** (`MAX_PLAYBACK_TTL_SEC`): the lesson length plus a margin, capped. The player asks for a new one, which re-runs the access check.
- The library must have token authentication on, and allow only tenant domains as referrers. Direct file and MP4 access stay off. The embed token covers the player page only, so CDN token authentication must also be on for the library's pull zone. This is library configuration, checked by the go-live checklist because the API cannot see it.
- **Watermark:** the page moves `BR-1042 · 077 xxx 4521` over the player. The API builds that text with the phone already masked. It deters sharing and helps trace a leak; it does not stop a screen recorder, and we must not claim that it does.

### 5. Progress and usage

- `lesson_progress` has one row per student and lesson: position, furthest point, completed time. A view is a distinct student who started the lesson. The position is a convenience the client reports; nothing about money or attendance may depend on it. Saving it runs the access check of §2.
- `usage_daily` stores bytes delivered and stored per tenant per day (Asia/Colombo). A job at 02:30 counts the day before, and tries the day before that again if it failed.
- **Bytes come from Bunny's CDN logs, not its statistics.** The Stream API reports views and watch time but no bytes. The logs name the video in every path, so each tenant gets exactly its own. They are kept for 3 days, must be switched on for the library's pull zone, and accept only the account's own API key. That key can do anything in the Bunny account, so only the worker gets it, never the API (`BUNNY_LOGS_*`).
- "Not measured" is stored as null, never as 0. Without log access the screens leave the figure out.

### 6. Tutes

- A lesson has at most one tute. It is a PDF of up to 50 MB, attached to any lesson, or the whole lesson when the source is `pdf`. Upload, keys and signed URLs follow [ADR 0009](0009-file-storage.md).
- **The uploaded file is never handed out.** A worker opens it, refuses files that are not a readable PDF or that have a password, removes scripts, launch actions, form submission and attached files, and stores the result under a new key. A file with an object the parser cannot read is refused too, and so is one from which no trial copy can be made. The upload is deleted once its signed URL has expired.
- **PDFs are parsed in a thread of their own**, with limits on time and memory. A hostile file ends that thread, not the worker.
- **Each student gets their own copy** with name, student number and masked phone on every page, large across the page and small at the bottom. It is made on the first request, so the API answers "preparing" and the client asks again. The access check in §2 runs on every request, before anything else.
- Names that cannot be written in Latin letters are left out of the mark. The student number always identifies the student.
- Copies are personal data and can be made again. They are deleted after 24 hours.
- The mark discourages sharing and shows whose copy it was. Someone with a PDF editor can remove it. We do not present it as protection.
- Jobs run on their own queue, `tutes`. A sweep every ten minutes repeats lost jobs and deletes old files, also for suspended and cancelled institutes.

## Alternatives considered

- **Self-hosted HLS on R2.** No licence cost, but we would run transcoding, key delivery and a player.
- **DRM (Widevine/FairPlay).** Stronger, but costs per licence and fails on many cheap or rooted phones. It can be added later at the same provider.
- **Storing "unlocked" on the lesson or enrolment.** Faster, but it can disagree with the ledger. Money rules stay in one place.
- **Trusting the webhook status.** Saves one request, but a leaked read-only key could then mark any upload ready.

## Consequences

- A tute URL that was already issued works for up to 10 minutes after a reversal, and a downloaded copy stays with the student.
- Playback fails closed: if Bunny or the database is down, no token is issued.
- A token already issued stays valid until it expires, so a reversal can take up to 2 h to stop a session in progress.
- Production needs the library API key, read-only key and token key, the webhook address registered at Bunny, and for usage the pull zone id and account key (worker only). Development and CI use the mock provider.
