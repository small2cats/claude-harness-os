# /issue — Defect -> Meta-RCA -> Gate Gap -> Fix -> Verify

Resolve a bug permanently by fixing both the code defect and the control-plane gap that allowed it to ship.

## Steps

1. **Reproduce & Isolate:** Capture a failing test or exact reproduction command before touching implementation files.
2. **Fresh-Context Meta-RCA:** Dispatch `meta-rca` (`opus`) with clean context to trace why existing hooks/tests missed the failure class.
3. **Harden the Guard:** Add or tighten the automated check, hook rule, or positive + negative regression tests covering the general class (run `node tools/mutation-proof/run.mjs` on critical guards).
4. **Fix & Verify:** Fix the defect cleanly, re-run the full test suite and `node tools/check-efficacy.mjs`, verify post-write outputs, and commit via scoped pathspecs.
