# Phase 3 invoice scale verification — 28 Oct 2026

Status: full invoice-generation scale benchmark passed locally after Docker recovery. Phase 3 remains open for its other gates.

## Resume point

The 19 Oct bug fixes and J-02/J-03 browser coverage are still present as uncommitted local changes on top of `120c649`. They were preserved. This continuation addresses the next outstanding FEE-01 gate: monthly invoice generation for 50 tenants in under five minutes.

The existing `fees-perf.int.test.ts` already supports `FEES_PERF_TENANTS=50` and defaults to five tenants for CI. It provisions a separate temporary test database using the shared local Postgres, with Testcontainers as a fallback, rather than reseeding the developer database. Setup is excluded from the measured generation interval. The test calls the real application service with the application DB role and tenant RLS context; it approximates four concurrent tenant jobs without measuring BullMQ scheduling overhead.

## Changes

- Assert the first billing pass adds exactly `tenants × students × 3` invoice lines.
- Check every tenant has the expected invoice and line counts, total fees, no fabricated payments, and the correct invoice projections. The fixture has two fee-bearing classes and one free class, so invoices are partially paid with zero allocated cents until money is received.
- Replace the previous always-true status assertion with exact projection checks.
- Rerun all tenants at concurrency four, rather than only the first tenant, and require zero new lines. Recheck counts, totals and status afterwards.
- Record initial and replay durations separately; keep the existing initial-generation budget unchanged (five minutes at 50 tenants).

No runtime application logic, API contract, dependency, migration or database grant changed in this continuation.

## Validation

| Check | Result |
| --- | --- |
| API TypeScript check | Passed |
| ESLint on changed benchmark | Passed |
| Diff whitespace check | Passed |
| Strengthened benchmark, 5 × 2,000 | Passed (82.84 seconds total process duration, including startup/setup/assertions/cleanup) |
| 50 × 2,000 initial generation | Passed: **67.5 seconds**, under the unchanged 300-second limit |
| Full 50-tenant replay | Passed: **11.9 seconds**, zero new lines |
| Exact counts, totals, projections, no fabricated payments | Passed before and after replay for every tenant |
| Repository lint | Passed (API fresh, 3 unchanged tasks cached) |
| Repository typecheck | Passed (API fresh, 6 unchanged tasks cached) |
| Repository Vitest | Passed: API 1,071 tests fresh, 5 unchanged package suites cached (2,337 total passing tests) |

The full run generated **100,000 invoices and 300,000 invoice lines**. Its total test-process duration was 164.95 seconds; the timed initial generation and timed replay above exclude setup, migrations, assertions and cleanup. Test setup generated 50 distinct active tenants and 100,000 students with three enrolments each (two fee-bearing classes and one free class). Correct counts and projections were checked independently in each tenant's RLS context. These are local service/DB results, not production capacity or cashier throughput measurements.

Environment: Intel Core i3-1005G1 (2 physical cores / 4 logical processors); Docker engine 29.8.1 with 4 CPUs and 6,104,002,560 bytes of allocated memory reported by `docker info`; Postgres `18.6-alpine`; Node 24.14.0; pnpm 11.25.0. Only this benchmark was running during the full-scale measurement. Results log: `.turbo/p3-invoice-scale-50.log` (git-ignored).

The fresh API regression run completed all 88 test files / 1,071 tests with no failures or skips
in 258.98 seconds. Its default five-tenant benchmark also passed with the stronger assertions.
The root test gate completed 6 tasks (5 cached) in 4m22.554s; log:
`.turbo/p3-invoice-scale-gates.log`. No application runtime source changed in this continuation,
so production builds and browser journeys were not repeated for this benchmark-only change.

The earlier 19 Oct measurement was five tenants, not fifty. Historical unit/browser results are distinct from the fresh benchmark results here.

## Resolved startup blocker

`docker desktop start` launched Desktop, but its Linux engine did not become available. The Docker backend startup log reports a Secrets Engine socket error: it cannot rename `%LOCALAPPDATA%/docker-secrets-engine/engine.sock` to `engine.sock.stale` because the file cannot be accessed by the system. `wsl --list --verbose` showed `docker-desktop` stopped. This is a Docker startup failure before any Remix container can run.

The owner manually started Docker and the engine recovered. `pnpm dev:stack` then brought Postgres, Valkey, Mailpit and S3 healthy. No factory reset, volume deletion, socket deletion, database reset or WSL shutdown was performed. Tests used their own temporary test databases and preserved the development tenants.

## Reproduce

```powershell
pnpm dev:stack
# First validate the strengthened assertions at CI scale:
pnpm --filter @remix/api exec vitest run --project=integration test/integration/fees-perf.int.test.ts --maxWorkers=1
# Then measure the full Phase 3 target:
$env:FEES_PERF_TENANTS='50'
$env:FEES_PERF_STUDENTS='2000'
pnpm --filter @remix/api exec vitest run --project=integration test/integration/fees-perf.int.test.ts --maxWorkers=1 --reporter=verbose --silent=false
Remove-Item Env:FEES_PERF_TENANTS,Env:FEES_PERF_STUDENTS
```

The full invocation exited 0: one test file and one test passed, with all assertions enabled. The measured invoice-generation scale/idempotency gate is satisfied on this local setup. This is not a production BullMQ scheduling test or a full fee-cycle load test with historical data. The real PayHere sandbox callback, cashier throughput and independent security reviews remain open. No commit or push was requested.
