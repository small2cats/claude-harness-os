# /spec — Author Verified Specification

Produce a crisp, unambiguous specification with numbered acceptance criteria (`AC-*`) and edge-case negative controls.

## Steps

1. Dispatch `researcher` (`sonnet`) to verify existing code paths, schemas, and constraints (return `<= 2 KB` distillate).
2. Engage `spec-writer` (`opus`) to author scope boundaries, `AC-01..N` criteria, error/boundary matrix, and explicit `OPEN:` markers for unresolved product questions.
3. Run an `auditor` (`opus`) check verifying every `AC-*` has a falsifiable test oracle and no hedge was silently dropped.
4. Save the spec to `docs/specs/` (or requested path) and present a concise summary with open decisions highlighted.
