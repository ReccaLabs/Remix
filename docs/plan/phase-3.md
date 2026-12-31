# Phase 3 — execution board (Money)

> Part of the [ReMix development plan](README.md). Scope and exit criteria: [05-roadmap.md → Phase 3](05-roadmap.md#phase-3--money-weeks-811). Money rules: [ADR 0008](../decisions/0008-fee-ledger.md); uploads: [ADR 0009](../decisions/0009-file-storage.md).

## Scope

FEE-01…12 · SET-02/03 · MSG-01/02/04 · student Pay screens · admin Fees tabs · receipts (PDF + 80 mm). Deferred: FEE-13 OCR (R1s), FEE-14 reconciliation (R2).

## How this phase is built

Codex (`gpt-6.1-sol`) wrote tracks 3-A…3-C2. From 3-D on (9 Oct 2026) Claude agents write each track in their own worktree (Opus for money/security paths, Sonnet for features); Claude (lead) writes the contracts and ADRs, reviews every PR, and reviews money/security code line by line before merge. 3-D and 3-F run in parallel (different areas; migrations 0017–0018 and 0019–0020); the rest run one at a time. Each track ends with a report in `docs/plan/reports/p3-<track>.md` (fixed format) and a PR with all 6 CI checks green.

| # | Track | Writer · effort | Review | Delivers |
| --- | --- | --- | --- | --- |
| 3-0 | Contracts + ADRs | Claude (lead) | owner | ADR 0008, 0009; `packages/types/src/api/fees.ts`; endpoints; money permissions |
| 3-A | Ledger core | Codex · high | Opus line by line | invoices/lines/payments/allocations/receipts tables, append-only grants, `recordPayment`, projections, unlock function, reversal, monthly invoice job, property tests (FEE-01, FEE-11) |
| 3-B | Settings + receipts | Codex · high | Opus (secrets) | SET-02 encrypted merchant secret, SET-03 bank details, fee settings, receipt data + PDF + 80 mm layout (FEE-09) |
| 3-C | Cash + manual | Codex · medium | Opus (money paths) | FEE-07 cash counter, FEE-08 manual payment, student fees view, FEE-10 history |
| 3-C2 | Student numbers + cards | Codex · high | Opus (lookup + codes) | STU-07 `NIL-26-0042` numbers; STU-06 permanent (ReMix-printed, barcode + optional QR/NFC) and temporary (institute-printed barcode) cards, order/activate/revoke, print, scan at the cash counter |
| 3-D | Slips | Claude Opus | lead (uploads) | storage provider (ADR 0009), media worker, FEE-05 upload, FEE-06 queue with A/R/S |
| 3-E | PayHere | Claude Opus | lead line by line | FEE-03 Pay screen, FEE-04 checkout + notify webhook, test payment |
| 3-F | SMS | Claude Sonnet | lead (wallet debit) | MSG-01 Notify.lk (primary, owner has an approved sender ID) + Text.lk (optional fallback) adapters, MSG-02 wallet, MSG-04 templates, FEE-12 reminders, FEE-02 invoices tab + reminder send |
| 3-G | Fees UI + journeys | Claude Sonnet | report + CI | admin Fees tabs polish, J-02, J-03, J-04, J-05, J-09 on local staging |
| 3-S | Security review | Claude Opus | — | PayHere notify, slips, ledger, secrets (two-reviewer rule) |

## Exit criteria (from the roadmap)

- [ ] J-02, J-03, J-04, J-05, J-09 green (PayHere **sandbox**, mock/Text.lk test SMS)
- [ ] Ledger property tests: random payments/reversals never produce a paid line without allocations ≥ amount
- [x] Monthly invoice-generation service idempotent; 50 tenants × 2,000 students < 5 min locally: 67.5 s first pass, 11.9 s full rerun, zero new lines ([28 Oct evidence](reports/p3-invoice-scale-2026-10-28.md)); BullMQ scheduling overhead not included
- [ ] Cashier: ≥ 3 slips/minute keyboard-only; cash counter < 30 s per student
- [x] Two-reviewer security review of PayHere notify + slip flows: done 31 Dec by two independent Claude reviewers, findings fixed ([report](reports/p3-s-security-review.md)). A human reviewer is still advised before real money

## Status

Paused 5 Oct 2026 (Claude/Codex weekly limits), resumed 9 Oct with Claude agents. Picture at the pause: [status-2026-10-05.md](status-2026-10-05.md).

| Track | Status |
| --- | --- |
| 3-0 Contracts + ADRs | merged #43 (+ #46) |
| 3-A Ledger | merged #44 |
| 3-B Settings + receipts | merged #52 |
| 3-C Cash + manual | merged #53 |
| 3-C2 Student numbers + cards | merged #54 |
| 3-D Slips | merged #60 |
| 3-F SMS | merged #58 (+ #61 fixes) |
| 3-E PayHere | merged #62 |
| 3-G Fees UI + journeys | UI merged #63; missing J-02 / J-03 SMS coverage completed and verified locally 19 Oct ([report](reports/p3-g-payment-journeys-closeout.md)); follow-up changes uncommitted |
| 3-S Security review | reviewed and fixed 31 Dec ([report](reports/p3-s-security-review.md)); not committed yet |

**19 Oct closeout:** J-02 now has desktop/mobile browser coverage using an intercepted external
gateway and test-signed notifications to the real API; J-03 verifies actual mock SMS delivery,
message rows and replay behavior. This is not a real PayHere sandbox transaction. The live
sandbox callback, 50-tenant performance/keyboard throughput evidence and required independent
security reviews remain open; Phase 3 is not closed.

**28 Oct resume:** invoice scale assertions strengthened to check all tenants, exact totals and
projections, and a complete idempotent rerun. Docker recovered after the owner manually started it.
The 50-tenant × 2,000-student benchmark passed: 67.5 s initial generation and 11.9 s replay
with no new lines ([report](reports/p3-invoice-scale-2026-10-28.md)). Real PayHere sandbox,
cashier throughput and independent security review gates remain open.

**31 Dec security review (3-S):** two independent reviews found no cross-tenant access and no
signature bypass, but found ways to unlock a month without paying and to lose track of real
money. All serious findings are fixed with tests (migrations 0023–0024). Still open: a real
PayHere sandbox payment, cashier throughput evidence and the follow-ups in the report.
