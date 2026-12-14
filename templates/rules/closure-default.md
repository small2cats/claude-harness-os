# Closure Default — Close Work, Do Not File It

Default action on any discovered defect or gap is to **fix and close it now**, never bank it to a backlog queue unless a concrete condition prevents immediate resolution.

## CD-1 Valid Reasons to File Instead of Closing

Record an item as deferred only when one of four explicit conditions holds (name it on the record with an accountable owner and review date):

1. **Blocked:** Missing external credential, hardware, or upstream dependency (name the exact blocker).
2. **Owned Elsewhere:** Another active slice owns the write glob or an explicit team member owns the subsystem (name the owner).
3. **Owner Authority:** Genuine product scope, irreversible production cutover, or policy decision requiring explicit human sign-off.
4. **Sequenced:** Explicitly ordered behind an active unit (name the prerequisite unit).

"Found while doing something else" is not a deferral reason.

## CD-2 What Never Belongs in an Escalation Queue

- **Defects with a known fix:** Urgency argues for fixing now, not asking permission.
- **Alarms or hook warnings:** An alert is a diagnostic job to resolve, not a decision to park.
- **Self-answered summaries:** Any note whose evidence already settles the question closes immediately.

## CD-3 Reversible Calls & Debt Drain

- Take defensible reversible calls immediately, log the rationale, and invite human veto rather than stalling progress.
- Every deferral ages (`created_at` + `owner`); actionable items older than their TTL lose deferral eligibility.
- Drain self-filed cleanup items before taking on new discretionary scope.
