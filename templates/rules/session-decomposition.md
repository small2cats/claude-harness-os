# Session Decomposition — Split at Deliverable Boundaries

Split large multi-part initiatives into sequential sessions only at clean deliverable boundaries — never to conserve context.

## Strict Ban on Capacity Framing

Never mention token limits, context headroom, compaction, or urgency inside prompts, slice briefs, or plans. Telling a model it is running out of room induces **Context Anxiety** (early stops, trimmed checks, speculative handoffs). External supervision belongs solely to `hooks/context-pressure-guard.mjs`, which operates out-of-band without capacity vocabulary.

## SD-1 Admission Predicate (All Three Required)

Plan a multi-session split only when **all three** hold:

1. **Decomposable:** Two or more work units are nameable up front with **disjoint write paths** (explicit path globs). Overlapping edits merge into one slice.
2. **Artifact-Complete:** Each unit ends at a named durable artifact on disk, and the next session treats that artifact as a complete input rather than relying on prior chat context.
3. **Worth a Session:** At least one unit exceeds ~30 minutes of active work so cold-start overhead (`P90 ~125K` setup tokens) is noise against the deliverable.

If fewer than three hold, skip session planning and execute directly.

## SD-2 Subagent vs. New Session

- Use a **subagent** when the output returns to the active thread and you continue working in the same session.
- Use a **new session** only when a durable artifact on disk replaces the current thread's working context.

## Inhibitors (Any One Stops Splitting)

1. Fewer than three `SD-1` conditions hold.
2. Write paths overlap across units.
3. Unattended overnight posture (`HARNESS_OVERNIGHT_ACTIVE=1`) is active — chain width stays `1` (strictly serial).
4. A gate requires one continuous context across the full deliverable.
