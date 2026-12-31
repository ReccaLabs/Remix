# Track 4-C: PDF tutes

LES-04 and the API of LES-10. No UI in this track. Rules: [ADR 0010](../../decisions/0010-protected-video.md) §6 and [ADR 0009](../../decisions/0009-file-storage.md).

## Built

- **Upload**: `POST /admin/lessons/pdf` makes a lesson that is a PDF. `POST /admin/lessons/:id/tute` attaches one to any lesson. Both return a signed upload address for that exact size and type, valid for ten minutes. `…/tute/submit` starts the check.
- **Check** (worker): the file is opened, not only sniffed. Unreadable files, files with a password and files that take too much time or memory are refused with a reason the teacher can be shown. Scripts, launch actions, form submission and attached files are removed.
- **Student copy**: `POST /me/lessons/:id/tute` runs the same access check as the lesson. It answers `preparing` until the copy is made, then a signed address valid for ten minutes. Every page carries name, student number and masked phone.
- **Staff copy**: `POST /admin/lessons/:id/tute/download`, without a mark, before the release time too.
- **Removal**: `DELETE /admin/lessons/:id/tute`, or deleting the lesson, deletes all its files.
- **Jobs** (`tutes` queue): check, copy, removal, and a sweep every ten minutes for whatever was lost.
- **Migrations 0028–0029**: `lesson_tutes`, `tute_copies`, both with forced RLS and column grants.
- Lesson answers now include `tute`. For a student it is `null` while the month is locked.

## New dependency

`@cantoo/pdf-lib` 2.11.1 (MIT) in `apps/api`. Our own PDF writer makes receipts and cannot change an existing file. The original `pdf-lib` has had no release since 2022; this is its maintained fork. It only runs inside the PDF thread.

## Decisions worth a look

- A ready tute cannot be overwritten. The teacher removes it first, so a class never loses its notes to a failed upload.
- A PDF lesson cannot lose its PDF; delete the lesson instead.
- Names in Sinhala or Tamil are left out of the mark, because the built-in PDF fonts only know Latin letters. The student number is always there. Adding a font is possible later.
- Copies are deleted after 24 hours and made again on request.
- `video-worker.module.ts` became `lessons-worker.module.ts` and now runs both lesson queues.

## Known limits

- The mark can be removed with a PDF editor. It discourages sharing; it does not prevent it.
- After a reversal, an address that was already issued works for up to ten minutes. A downloaded copy stays with the student.
- No virus scan yet (ClamAV, R2 release).
- Rewriting makes a digital signature in the file invalid.
- Nothing limits an institute's total storage yet.
- The sweep covers active, trial and past-due institutes only, as for videos.

## Tests

- `apps/api/src/modules/lessons/tute-pdf.test.ts`: marks on every page, scripts removed, bad and locked files, time limit, a small file that unpacks into gigabytes
- `apps/api/test/integration/lesson-tutes.int.test.ts`: roles, teacher scope, other institutes, unpaid and reversed payments, whose name is in which copy, lost jobs, expiry, rate limit
- `packages/db/test/lessons.test.ts` and the generated isolation suite
- By eye: marks on upright, rotated and cropped pages. 65 PDFs found on this Mac were all rewritten without an error

## Gates

Run uncached on 31 Dec 2026:

| Gate | Result |
| --- | --- |
| `pnpm lint`, `pnpm typecheck`, `pnpm build` | pass |
| `pnpm test` | types 157, site 77, ui 58, db 561, web 480, api 1158 passed; 3 S3 tests skipped there |
| S3 storage tests, against a temporary SeaweedFS | 3 passed |
| Built worker with a temporary database, queue and S3 storage | checked an uploaded PDF and made a marked copy, about 0.3 s each; no failed jobs |
| Playwright journeys, desktop and phone, installed Chrome | 60 passed, 2 skipped |

The journeys cover the existing screens only. No journey touches lessons yet.

## Not done

- No screens. The upload dialog is 4-D, the student's download button is 4-E.
- Uploading from a browser needs the storage address in the CSP and in the bucket's CORS rules. Check this in 4-D.
- Not tried against Cloudflare R2, only against the S3-compatible storage used in development.
- The lead's line-by-line review.

## Review these files first

1. `apps/api/src/modules/lessons/tute-pdf.thread.ts` and `tute-pdf.ts`
2. `apps/api/src/modules/lessons/tutes.service.ts` (`myCopy`)
3. `packages/db/migrations/0029_lesson_tutes_rls.sql`
4. `apps/api/src/modules/lessons/tute-jobs.ts`
