# Quantitative Claims — Bind Every Number to Its Population

A bare number carries no type in markdown — prose makes a synthetic estimate look identical to a production measurement. Every load-bearing number must carry its measurement receipt.

## QC-1 Required Receipt

Any number a design decision, audit verdict, or user summary turns on carries **at the point it is written**:

- **Population** (exact set and count `n` measured)
- **Method** (command, script, or log query)
- **Date**

Missing any of the three? Label it **`UNRECEIPTED — provisional`**, never fact. Non-load-bearing conversational counts do not need receipts.

## QC-2 No Silent Scope Transfer

A ratio measured on one population does not automatically transfer to a larger or different population. Re-measure over the new scope before stating the number as a property of the wider system.

## QC-3 Label Synthetic Figures Explicitly

Numbers produced by unit-test fixtures, simulations, or parameter sweeps describe the model, not production reality. Mark them **`SYNTHETIC`** inline where written.

## QC-4 Re-Check Re-Cited Numbers

Re-citing an older count in a new decision requires re-running the check or writing `as of YYYY-MM-DD`. Stale snapshots presented as current are treated as misstatements.

## QC-5 Executor Self-Reported Deltas

Tools reporting "freed N tokens", "moved N files", or "reduced bytes by X" must re-measure the mutated target on disk **after** the write and report the verified post-write delta, never only the intended delta.
