---
name: vault-optimization
description: Keep rules, skills, and memory files under 2.4 B/tok ceilings without silent archival losses or inflated projections.
---

# Vault & Corpus Optimization

Maintain slim always-loaded instructions and lossless archival across `memory/` and `.claude/`.

## Principles

1. **Measure at `2.4` B/tok:** Dense markdown compresses worse than prose (`bytes / 4` undercounts by `35-40%`). Check real byte sizes against `harness.config.json` `corpusCap`.
2. **Demote Rationale Before Splitting:** Move background history, incident numbers, and verbose examples to `docs/`, leaving only executable triggers and rules inside `.claude/rules/`. Splitting one resident file into two resident files adds fixed overhead.
3. **Use Path-Scoped Frontmatter (`paths:`):** Rules needed only for specific subsystems belong under `paths:` frontmatter so they count against `onDemandMaxTokens` rather than `alwaysLoadedMaxTokens`.
4. **Lossless Archival Conservation:** Never count a deletion as a healthy size reduction. Verify destination files exist and match SHA-256 before removing originals, and inspect `node tools/read-content-journal.mjs` for `H-A` reverts or `H-B` unpersisted edits.
5. **Re-Measure Post-Write Deltas:** Report actual observed before/after byte and token counts measured after writes complete.
