---
name: session-decomposition
description: Partition multi-deliverable projects into clean sequential or parallel sessions across disjoint write paths without capacity framing.
---

# Session Decomposition

Use this skill when a project satisfies all three `SD-1` criteria (Decomposable onto disjoint write globs, Artifact-Complete handoffs, and Worth a Session >30 min).

## Rules

1. **Zero Capacity Vocabulary:** Never frame session splits around token limits, context windows, compaction, or urgency (`C11_BANNED_TERMS` in `hooks/context-pressure-guard.mjs`). Frame every boundary purely around completed artifacts and objective verification gates.
2. **Disjoint Write Globs:** List explicit `writes:` globs per slice. If two slices edit the same file, either serialize them sequentially or extract the shared file into a dedicated prerequisite slice.
3. **Cold-Start Handoff Artifacts:** Every slice ends by writing a named durable artifact on disk (`docs/specs/...` or `memory/sessions/<slug>.md`) plus exact verification commands so the next slice starts clean without reading prior chat transcripts.
4. **Serial Overnight Constraint:** When `HARNESS_OVERNIGHT_ACTIVE=1`, execute slices strictly serially (`width = 1`).
5. **External Context Supervision:** During chained runs, `HARNESS_CHAIN_PLANDIR` + `HARNESS_CHAIN_SLICE` let `hooks/context-pressure-guard.mjs` trigger a clean milestone closeout externally without leaking capacity framing into prompts.
