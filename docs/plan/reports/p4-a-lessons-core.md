# Track 4-A: Lessons core

LES-01, LES-03, LES-05, and the API of LES-07 and LES-08. No UI in this track. Rules: [ADR 0010](../../decisions/0010-protected-video.md).

## Built

- **Contracts** (`packages/types/src/api/lessons.ts`): six endpoints, permissions `lessons.read` and `lessons.write` (owner, admin, teacher), error code `PAYMENT_REQUIRED`.
- **`lessons` table** (migrations 0025–0026): RLS, column-level grants, soft delete that cannot be undone. The database itself refuses a paid YouTube lesson and a ready video without a provider id.
- **Staff API**: list by class, month and title; add a YouTube link; edit; delete. Teachers reach only their own classes. Every change is audited.
- **Student API**: one month of a class, and one lesson.
- **Access rule**: `monthAccess` in `apps/api/src/modules/fees/access.ts` reads the ledger; `canAccess` is now a thin wrapper around it, so there is still one rule.

## What a student gets

| Case | Answer |
| --- | --- |
| Paid lesson, month paid | the lesson |
| Paid lesson, enrolled that month, not paid | 403 `PAYMENT_REQUIRED`, without title or notes |
| Paid lesson of a month they were not enrolled in | 404 |
| Not released, still processing, failed, deleted, other institute, unknown id | the same 404 |
| Free lesson | open to every signed-in student of the institute |
| Payment reversed | locked again on the next request |

A locked month still lists its titles, so the student sees what they would unlock.

## Decisions worth a look

- A student who leaves a class keeps the months they paid for.
- The unique index on the video id is per tenant. A global one would let an institute learn that another holds a given id, so the webhook in 4-B must look the tenant up through a narrow function.
- "Scheduled" is derived from the release time. No job publishes lessons.
- The staff list returns at most 200 lessons and says when it was cut.

## Tests

- `packages/types/src/api/lessons.test.ts`, `packages/types/src/permissions.test.ts`
- `packages/db/test/lessons.test.ts`, plus the generated isolation suite
- `apps/api/test/integration/lessons.int.test.ts`: every role, both tenants, unlock and re-lock, release time, teacher scope

## Gates

Run uncached on 31 Dec 2026, with tracks 3-S and 4-A in the same working tree:

| Gate | Result |
| --- | --- |
| `pnpm lint`, `pnpm typecheck`, `pnpm build` | pass |
| `pnpm test` | types 154, site 77, ui 58, db 524, web 480, api 1092 passed; 3 S3 tests skipped there |
| S3 storage tests, against a temporary SeaweedFS | 3 passed |
| Playwright journeys, desktop and phone, installed Chrome | 60 passed, 2 skipped |

The journeys were run before the test harness fix described in the [3-S report](p3-s-security-review.md#gates); no product code changed after them. They do not cover lessons, which have no screens yet.

## Not done

- Protected videos cannot be uploaded or played yet (4-B). PDF tutes are 4-C, screens are 4-D and 4-E.
- Nobody but the author has reviewed this. The access rule needs the lead's review before merging.

## Review these files first

1. `apps/api/src/modules/fees/access.ts`
2. `apps/api/src/modules/lessons/my-lessons.service.ts`
3. `packages/db/migrations/0026_lessons_rls.sql`
