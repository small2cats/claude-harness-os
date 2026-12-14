# /orchestrate — Wave-Planned Parallel Delivery

Decompose the request into disjoint write paths and coordinate parallel execution with fresh-context verification.

## Steps

1. Partition tasks by **disjoint write globs**; merge or serialize overlapping scopes.
2. Dispatch `builder` (`sonnet`) workers for implementation and `researcher` (`sonnet`) workers for `>20 KB` lookups, always including an explicit delivery clause (`SendMessage` or artifact path).
3. Monitor worker outputs, continue long-lived implementation workers via `SendMessage`, and never edit files owned by an active worker.
4. Once implementation completes, dispatch a **fresh-context** `reviewer` (`opus`) over the diff and test output.
5. Run final test suite + `node tools/check-efficacy.mjs`, commit scoped changes with pathspecs, and update `memory/session-handoff.md`.
