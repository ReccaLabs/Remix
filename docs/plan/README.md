# ReMix development plan

> The complete plan for building the ReMix LMS platform — from foundation to general availability and beyond. Owned by Irusha Shaveen (Recca Labs). Last updated 1 Jan 2027.

## Read in this order

| # | File | Answers |
| --- | --- | --- |
| 1 | [01-product.md](01-product.md) | Vision, users & roles, needs with "satisfied when" signals, scope and MVP (MoSCoW) |
| 2 | [02-features.md](02-features.md) | Every feature (`MOD-NN`) with screen, need, release and acceptance criteria; the money/access business rules |
| 3 | [03-architecture.md](03-architecture.md) | System design, multi-tenancy (RLS), identity, data model, API conventions, integrations, jobs, infra |
| 4 | [04-quality.md](04-quality.md) | NFRs, Definition of Ready/Done (story → release), test strategy + critical journeys, threat model, release process |
| 5 | [05-roadmap.md](05-roadmap.md) | Phases 1–10 with exit criteria, timeline, long-lead tracks, design gaps, risks, ADR backlog |
| — | [phase-1.md](phase-1.md) | Phase 1 execution board: tracks, branches, ownership, decisions, status |
| — | [reports/p3-g-payment-journeys-closeout.md](reports/p3-g-payment-journeys-closeout.md) | **19 Oct browser coverage closeout:** J-02 card payment, J-03 slip SMS, local validation and remaining Phase 3 gates |
| — | [reports/p3-invoice-scale-2026-10-28.md](reports/p3-invoice-scale-2026-10-28.md) | **28 Oct scale verification:** 50 tenants × 2,000 students; initial generation 67.5 s, full idempotent replay 11.9 s |
| — | [status-2026-10-05.md](status-2026-10-05.md) | Historical pause snapshot (5 Oct): what was built then, distance to R1 and how to resume |
| — | [phase-4.md](phase-4.md) | **Current phase:** Phase 4 execution board (Lessons): tracks, migration numbers, status. All screens, the API and the journeys (4-G) are built on the mock video provider; the security review (4-S) has its fixes and waits for a person's review |
| — | [phase-5.md](phase-5.md) | Phase 5 execution board (Live classes and attendance): tracks, migration numbers, screens still to be designed, status. Only the contracts and the proposed ADR 0011 exist (5-0) |
| — | [phase-3.md](phase-3.md) | Phase 3 execution board (Money): tracks, status |
| — | [phase-2.md](phase-2.md) | **Status report (3 Oct) and Phase 2 plan**: what is done, carry-overs, Phase 2 scope, tracks, decisions |
| — | [phase-1-report-si.md](phase-1-report-si.md) | Phase 1 වාර්තාව සිංහලෙන් — හැදුවේ මොනවද, PRs/branches/Docker පැහැදිලි කිරීම, ඊළඟ පියවර |

How tracks are built (Codex writes, Claude leads): [docs/agents/codex-subagent.md](../agents/codex-subagent.md) and the `/codex-subagent` Claude skill.

Related: [DEVELOPMENT.md](../../DEVELOPMENT.md) (stack, security checklist §5) · [DESIGN.md](../../DESIGN.md) (design system, screen → route map) · [CLAUDE.md](../../CLAUDE.md) (rules for AI assistants) · [docs/decisions/](../decisions/) (ADRs).

## Traceability

```
Need (N-STU-2)  →  Feature (FEE-04, FEE-05)  →  Design (Student Pay.dc.html 6a–6g)
               →  Story (DoR/DoD)            →  Tests (unit + isolation + E2E J-02, J-03)
               →  Phase exit criteria (Phase 3)  →  Release gate (R1)
```

Use the IDs in branch names, PR titles and commits: `feat(fees): FEE-06 slip approval queue`.

## Status

Update this table at every phase boundary (and feature statuses in 02-features.md as they ship).

| Phase | Name | Release | Status | Target (est.) |
| --- | --- | --- | --- | --- |
| 0 | remix.lk marketing site | R0 | ✅ Built — launch tasks pending (D1, Turnstile, legal review, deploy) | done |
| 1 | Foundation & walking skeleton | — | ✅ Done 3 Oct 2026 ([board](phase-1.md)) | weeks 1–4 |
| 2 | People & classes | R1 | ✅ Done (#38–#42, [plan](phase-2.md)) | weeks 5–7 |
| 3 | Money (fees, PayHere, slips, cash) | R1 | 🟡 Implementation merged; security review done and fixed (31 Dec); real PayHere sandbox payment and cashier throughput pending ([board](phase-3.md)) | weeks 8–11 |
| 4 | Learning (protected video, tutes) | R1 | 🟡 Built on the mock video provider: lessons, uploads, tutes, admin and student screens, progress, journeys; the security review is fixed but not yet reviewed by a person; real Bunny and a real phone are open ([board](phase-4.md)) | weeks 12–14 |
| 5 | Live classes (Zoom) & attendance | R1 | ⬜ Contracts and proposed ADR 0011 written, waiting for review; nothing built yet ([board](phase-5.md)) | weeks 15–17 |
| 6 | Institute website, messages, reports | R1 | ⬜ | weeks 18–20 |
| 7 | Platform admin & ReMix billing | R1 | ⬜ | weeks 21–23 |
| 8 | Hardening & pilot launch | **R1 gate** | ⬜ | weeks 24–27 (+ pilot month 28–31) |
| 9 | General availability | **R2 gate** | ⬜ | weeks 32–40 |
| 10 | Growth (gate app, mobile, white-label, exams) | R3 | ⬜ | week 41+ |

## Knowledge graph

The repository has a graphify knowledge graph in `graphify-out/` covering code, docs, plan and designs. Use it before changing an unfamiliar area:

```bash
/graphify query "how does a student's month get unlocked?"
/graphify path "FEE-06" "bank_slips"
/graphify explain "withTenant"
```

Refresh it after a feature lands (part of the feature Definition of Done):

```bash
/graphify . --update
```

## Changing the plan

The plan is a living document. Scope moves between releases only at phase boundaries, recorded in the roadmap with a one-line reason. Architecture changes need an ADR. Never delete a feature ID — mark it `Dropped` with the reason, so traceability survives.
