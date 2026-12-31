# Track 4-D: admin Lessons screens

LES-01, 02, 03, 04 and 05 for staff, from `Admin Lessons.dc.html` 9a–9e. Rules: [ADR 0010](../../decisions/0010-protected-video.md) and [ADR 0009](../../decisions/0009-file-storage.md).

## Built

- **List** `/admin/lessons` (9a, 9d): search, class, month and kind in the address; table from 1024 px, cards below. A teacher sees only their own classes. While a video or PDF is being processed the list looks again every 30 seconds.
- **Add lesson** (9b, 9c, 9e): one panel for a video, a YouTube link or a PDF. A PDF can be attached to any of them. The YouTube warning is always shown and there is no paid choice for it.
- **Lesson panel**: status in words, title, notes, month, release time, who can watch, delete. The PDF part shows why a file was refused, and offers download, remove or another file.
- **Uploads** go from the browser straight to the video service and to private storage, with percent, size and time left. They go on when the panel closes and when another admin page opens; a small tray shows them. Closing the tab asks first. After a lost connection they go on by themselves. After a crash, choosing the same file in the lesson panel goes on where it stopped.
- **Navigation**: Lessons in the sidebar, on the phone's More page, and behind the Lessons tab of a class. Only people with `lessons.read`.
- **API**: one new optional filter, `source`, on `GET /admin/lessons`. No migration.

## New dependency

`tus-js-client` 4.3.1 (MIT) in `apps/web`. Bunny takes resumable uploads only by the TUS protocol, and this is the protocol's own client. It is loaded when somebody uploads a video, so other pages do not download it.

## New setting

`VIDEO_UPLOAD_ORIGIN` (web). Production: `https://video.bunnycdn.com`. If it is missing, the browser blocks video uploads. `STORAGE_ORIGIN` is needed as before.

## Security

- The CSP of tenant `/admin` pages now allows `connect-src` to those two exact origins. It has to be every admin page: moving between pages keeps the first page's policy. The staff login page is one of them. Student pages, the public site and the platform admin are unchanged. `img-src`, `script-src` and `form-action` are unchanged.
- The browser never holds an API key. It gets a signature for one video that runs out after an hour, and asks for a new one while it uploads.
- An uploaded PDF or video sends no cookies to the other service.

## Different from the design

- The design shows the upload running while the form is filled in. Here the lesson is saved first and then the upload starts, because the API needs the class and title before it can make the video. The panel can be closed at once.
- PDF is a third kind in the form. The design's list has PDF lessons but its form had no way to add one.
- "Views" shows "—", and the line under the title shows no GB. Those numbers come with 4-F.
- An added column, "Who can watch", because it decides who gets in.

## Known limits

- In local development nothing answers at the mock video service, so a video upload ends with "The connection was lost". "Check again" in the lesson panel then marks it ready. PDFs upload for real.
- A phone may stop an upload when the browser goes to the background. Choosing the same file again goes on.
- Uploads live in one tab. Reloading the page stops them; the lesson then says how to continue.
- The list shows the newest 200 lessons and says so.
- Staff cannot play the video yet. The player comes with 4-E.
- `apps/web/test/mock-api.mjs` does not know lessons.

## Tests

- `apps/web/src/lib/lessons.test.ts`: filters, Colombo release times, form and file checks, only changed fields are sent
- `apps/web/src/lib/uploads/*.test.ts`: the real TUS client against a small fake server (signed headers, renewal, continuing), progress and time left, lost connection, refusal, stop
- `apps/web/src/components/lessons/lessons.test.tsx`: list, add, edit, delete, PDF states, upload tray, axe
- CSP, settings and proxy tests; API test for the new filter
- `e2e/tests/lessons.spec.ts` on desktop and phone: see `e2e/README.md`

## Gates

Run on 31 Dec 2026:

| Gate | Result |
| --- | --- |
| `pnpm lint`, `pnpm typecheck`, `pnpm build` | pass |
| `pnpm test` | types 157, site 77, ui 58, db 561, web 523, api 1158 passed; 3 S3 tests skipped there |
| S3 storage tests, against a temporary SeaweedFS | 3 passed |
| Playwright journeys, desktop and phone, installed Chrome | 62 passed, 2 skipped |

By eye: list, add, tray and edit at 390, 768 and 1440 px.

## Not done

- Not tried against a real Bunny library or Cloudflare R2. Before staging: Bunny keys, `VIDEO_UPLOAD_ORIGIN`, and a CORS rule on the R2 bucket that allows PUT from the tenant addresses.
- Not tried on a real phone or with a file larger than 1 MB.
- The lead's review.

## Review these files first

1. `apps/web/src/proxy.ts` and `apps/web/src/lib/security-headers.ts`
2. `apps/web/src/lib/uploads/tus-video.ts` and `upload-manager.ts`
3. `apps/web/src/components/lessons/lesson-create.tsx`
