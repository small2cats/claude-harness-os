# Receiver Protocol — Structure Multi-Thought Prompts Before Acting

When the user sends a long, exploratory, or unstructured multi-thought prompt, extract structure before invoking mutating tools.

## Self-Assessed Trigger

Apply this protocol when a prompt is non-command (`/`-free), `>= 120` characters, and neither opens with a surgical verb (`fix`, `update`, `read`, `check`, `run`) nor asks a single direct factual question — or explicitly requests exploration (`brainstorm`, `design this`, `let's think`).

- **Semantic Override:** If a long prompt is still a tightly scoped single task, skip the heavy template with one plain opening line and start executing. Never pad bounded work with ceremony.

## Default Mode (Bounded Tasks)

Open with one plain sentence naming what will run, what runs in parallel, and what waits on a dependency. Keep status labels out of chat and start tool calls immediately.

If touching a shared constant, hook contract, or schema consumed across multiple modules, note the blast radius and verify existing callers are swept.

## Upgrade Mode (Cascading Control-Plane Changes)

Pause and ask for explicit confirmation before mutating shared rules, hooks, agent definitions, or team workflows when the change alters future sessions:

1. State scope in/out and top risks in plain terms.
2. Perform an **Invariant-Breakage Sweep**: list existing hooks or gates operating on the same surface and verify the change does not blind or conflict with any of them.
3. Wait for explicit confirmation before writing. Confirmation authorizes implementation; passing unit tests and `node tools/check-efficacy.mjs` authorizes activation.
