---
name: ac-traceability
description: Verify cross-artifact joins from specification acceptance criteria (AC-*) through implementation and executable tests.
---

# Acceptance Criteria Traceability

Prevent silent spec-to-test gaps, dropped hedges, and unverified external assertions.

## Checklist

1. **Unique Identifiers (`AC-*`):** Every testable requirement in a spec carries a stable ID (`AC-01`, `AC-02`, ...). Empty stems or unnumbered bullets fail review.
2. **Cross-Artifact Join:** Verify 100% of `AC-*` items in the spec resolve to either (a) an implementation file + passing automated test, or (b) an explicit `N/A` rationale approved by the owner.
3. **Hedge Preservation:** Check that any `OPEN:` or conditional hedge in the parent spec survives verbatim into downstream task briefs and test plans (never quietly flattened into unconditional assertions).
4. **Two-Direction Assertions:** For every guard or validator `AC-*`, confirm both a failing positive fixture AND a clean negative control exist in `tests/`.
5. **External Parity Receipts:** Any claim matching another system ("works like X") requires an observed verification receipt (`source`, `method`, `date`), never prose from memory.
