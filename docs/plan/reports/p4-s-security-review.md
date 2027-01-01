# 4-S security review report (Lessons)

- Status: the code review and its fixes are done. **A person still has to review this** (two-reviewer rule).
- Branch: `feat/p4-s-security-review`, from `feat/p4-g-journeys` (90241f4). No PR.
- Feature IDs: review of LES-01 to LES-11, except the deferred parts
- Migrations added: `0032_lesson_file_cleanup.sql`
- Contract changes (packages/types): `isClassScoped(roles, permission?)`; lesson title, notes and search refuse NUL
- New dependencies: none

## How it was reviewed

One Claude reviewer read the access rule, playback, webhook, uploads, progress, migrations 0025 to 0031, every lessons endpoint and the web policy on 1 Jan 2027. Suspected problems were first shown with a small attack file or request, then fixed. Each fix has a test that was run without the fix and failed, except number 5, where the 500 answers were seen in a probe before the fix. Bunny's public documentation was read for the signing rules; no real Bunny account was used.

No way was found for an unpaid student to open a paid lesson, or for one institute to reach another's.

## Findings and fixes

| # | Severity | Finding | Proof | Fix |
| --- | --- | --- | --- | --- |
| 1 | High | **A script could get through the PDF cleaner.** pdf-lib copies an object it cannot read byte for byte, so the cleaner never looked inside. A slightly broken `JavaScript` or `Launch` action reached students. Whether it runs depends on their PDF reader | Files with `/X ]` or `1.2.3.4` in the action: `app.alert` and `calc.exe` were still in the cleaned file | Such a file is refused as "unreadable" (`tute-pdf.thread.ts`) |
| 2 | Medium | **A PDF could pass the check and then fail for every student.** Each request for a copy started the failing job again, on the queue all institutes share | A page without a size, and a file of 100,000 pages: accepted when checked, refused when marked | The check also makes a trial copy, in at most 30 seconds (`checkPdf`) |
| 3 | Medium | **Files of suspended and cancelled institutes were never deleted.** Student copies hold a name and masked phone number and may live 24 hours. Deleted videos also stayed at Bunny | No clean-up job was created for either status | Migration 0032 `file_cleanup_tenants()`: tenant ids only, used by both lesson sweeps |
| 4 | Low | **A second staff role opened every class.** A teacher who was also a cashier could list, add and delete lessons of all classes. Not reachable today: invitations and role changes give one role | The list and the delete worked with both roles in the database | Only roles that grant lessons count (`scope.ts`, `permissions.ts`) |
| 5 | Low | A NUL character in a title, note or search gave a 500 | Three requests, three 500 answers | Field error 400 |
| 6 | Low | A PDF link could open a file on a network path; Windows may send the reader's login there. It needs a click | `//evil.example/share` was still in the cleaned file | `GoToR` actions are removed |

A 48 MB PDF still passes the check: 0.4 seconds instead of 0.2 on this laptop.

## Checked and found safe

- **Access rule:** playback, tutes, lesson detail and progress use one function, and it reads the ledger each time. Unpaid and reversed give 403. Unreleased, deleted, unfinished, another class and another institute give 404. A locked answer has no id, notes or file. Free lessons stay inside the institute.
- **Playback passes:** at most 2 hours, signed over key, video id and expiry, as Bunny documents. Keys and passes do not reach logs or error texts. No pass when the provider or the limiter is down.
- **Webhook:** signature compared in constant time over the raw body, before parsing. Forged, unsigned, form-encoded and wrong-library requests change nothing. Repeated and late ones converge, because the video is read back from the provider. Bunny documents no replay protection, so this matters.
- **Uploads:** the signed address fixes type and exact size (tested against S3 storage). Keys are made by the server. Links live 10 minutes. Each student has an own copy and key. Hidden action types (`/J#61vaScript`, or a type stored elsewhere) are removed.
- **Progress and usage:** the student comes from the session, each save passes the access rule, and each institute gets only the bytes of its own videos.
- **Database:** RLS and least grants on all six tables, `tenant_id` in every foreign key between tenant tables, pinned `SECURITY DEFINER` functions. `lesson_videos` is not forced, on purpose, and is listed as an exception.
- **Endpoints:** role or student check on each, teacher scope before every read and write, strict input, CSRF check except on the signed webhook, audit entries for create, edit, delete and tute changes.
- **Web:** iframes only on `/app/lessons/<id>` and only from two exact origins; uploads only from admin pages; player messages need the right frame and the exact origin; no raw HTML.

## Still open

| # | Severity | What | Who |
| --- | --- | --- | --- |
| A | **High, before go-live** | **Direct video addresses.** Bunny's embed token protects the player page only. The video files have their own addresses, and the video id is visible to the student. CDN token authentication must be on for the library's pull zone, and a direct `playlist.m3u8` must be refused. Our code cannot see this | Owner, with the Bunny account |
| B | High, before go-live | Referrer lock. A pass opened outside our page plays without the watermark until it expires | Owner |
| C | Medium | **No limit on video size or total storage per institute.** Not fixed, because it is not small: the API does not learn a video's size before the upload, the Lite plan has no storage limit, and somebody must decide what counts and what the teacher sees. Today one staff user can start 60 uploads an hour. `PLAN_LIMITS.storageGB` has the numbers to build on | Owner decides, then a small track |
| D | Medium | One queue makes all student copies, two at a time, for all institutes. A slow PDF and a large class can delay the others | Load test before go-live |
| E | Low | Not known: can a finished video be replaced while its one-hour upload signature is valid? Bunny does not say. Only staff who can upload have one | Test with the test library |
| F | Low | The copy clean-up removes 100 per institute every ten minutes (14,400 a day). A very large institute could go over 24 hours | Watch |
| G | Low | The slip photo clean-up (Phase 3) skips suspended institutes as well. `file_cleanup_tenants()` could serve it | Next fees change |
| H | Low | The Bunny account key is meant for the worker only, but the API starts with it set too | Deployment checklist |
| I | Known | No virus scan. The watermark can be removed. After a reversal a pass works up to 2 hours and a tute link up to 10 minutes | Accepted in ADR 0010 |

## Gates

Run on 1 Jan 2027, on a temporary stack of its own:

| Gate | Result |
| --- | --- |
| `turbo run lint typecheck`, without cache | 11 of 11 tasks pass |
| types, all tests | 160 passed |
| db, all tests with the isolation suite | 582 passed |
| api, unit tests | 637 passed |
| api, integration tests: lessons, and the staff, student and class files that use the same scope | 174 passed |
| api, S3 and Valkey tests | 3 and 14 passed |
| web, tests of Lessons admin, proxy, security headers and player messages | 65 passed |

## Full run after the review

Later on 1 Jan 2027, after `main` (two dependency updates) was merged into this branch:

| Gate | Result |
| --- | --- |
| Lint, and typecheck of every package | pass |
| Tests: api 1,189 (637 unit, 535 integration, 17 S3 and Valkey), db 582, web 579, types 160, site 77, ui 59 | 2,646 passed |
| Builds: api, web, site | pass |
| Playwright journeys, desktop | 34 passed, 1 skipped |
| Playwright journeys, phone size | 36 passed, 1 skipped |

The skipped one is the Zoom part of J-05 (Phase 5). The journeys use the mock video provider and installed Chrome.

## Not run

- CI, because there is no pull request. That includes the API image, the dependency audit, and the secret and code scans
- The check on a real phone
- Anything against a real Bunny account

## Review these files first

1. `apps/api/src/modules/lessons/tute-pdf.thread.ts` and `tute-pdf.ts` (`checkPdf`)
2. `packages/db/migrations/0032_lesson_file_cleanup.sql`
3. `packages/types/src/permissions.ts` and `apps/api/src/modules/people/scope.ts`
4. `apps/api/src/modules/lessons/tute-jobs.ts` and `video-jobs.ts`
5. Unchanged, but the most important to read: `apps/api/src/modules/fees/access.ts` and `lessons/my-lessons.service.ts`
