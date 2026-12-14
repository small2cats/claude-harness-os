# Conductor Doctrine — Judgment Inline, Bulk Offloaded

The main thread holds only judgment work: architecture, trade-offs, user communication, escalation calls, and edits to `.claude/`, `hooks/`, and `memory/`. Mechanical collection and bulk reads run in subagents.

## Admission & Triage

1. **C1 Bulk-Result Control:** Any consult-only file read or tool result expected above `20 KB` (`bulk-admission-preflight.mjs` / `bulk-result-guard.mjs`) stays out of main context. Read a targeted slice (`offset`/`limit`) or dispatch a read-only `researcher` returning a `<= 2 KB` distillate. Never re-read raw content a worker already summarized.
2. **Tiered Delegation:**
   - **Judgment (`opus`):** novel design, spec authoring, adversarial code review, root-cause analysis (`reviewer`, `auditor`, `spec-writer`, `meta-rca`, `evolver`). Enforced by `judgment-seat-repair.mjs`.
   - **Execution (`sonnet`):** bounded implementation, multi-step verification batteries (`>= 3` deterministic checks returning per-step pass/fail lines), multi-turn probes (`builder`, `researcher`, `orchestrator`).
   - **Fast (`haiku`):** narrow, objective-spec extraction only.
3. **Fractal Discipline:** Subagents apply the same `20 KB` boundary recursively via targeted reads (`grep` + `offset`/`limit`) or nested read-only lookups with explicit model pins.

## Continuity vs. Fresh Context

- **Continue (`SendMessage`)** long-lived exploration or multi-leg workers within the ~5-minute prompt-cache TTL to avoid re-paying `P90` cold-start setup tokens.
- **Mandate Fresh Context** for independent `reviewer`, `auditor`, and `meta-rca` passes — an author never grades its own diff.
- **Anti-patterns:** delegating a single tiny read, forwarding raw dumps back to main, running `>= 12` inline probes without parallelizing (`saturation-guard.mjs`), or passing judgment work down to an execution tier.
