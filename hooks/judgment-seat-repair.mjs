import fs from 'node:fs';
import path from 'node:path';
import {
  readHookInput,
  emitUpdatedInput,
  emitAdditionalContext,
  runHook,
  isMainModule,
} from './lib/io.mjs';
import { resolveProjectDir, loadConfig, resolveHookMode } from './lib/config.mjs';
import { resolveStateDir, appendJsonl } from './lib/jsonl.mjs';
import { extractServedModels } from './lib/transcript.mjs';

function isModelRestricted(modelStr, restrictedModels) {
  const m = String(modelStr || '').trim().toLowerCase();
  if (!m) return false;
  return restrictedModels.some((r) => m === r || m.startsWith(`${r}-`) || m.includes(r));
}

export async function main() {
  const { ok, payload } = readHookInput();
  if (!ok || !payload) return;
  if (payload.tool_name && payload.tool_name !== 'Agent') return;

  const projectDir = resolveProjectDir(payload);
  const config = loadConfig(projectDir);
  const mode = resolveHookMode(config, 'judgmentSeat', 'HARNESS_TIER_REPAIR');
  if (mode === 'off') return;

  const ti = payload.tool_input && typeof payload.tool_input === 'object' ? payload.tool_input : {};
  const seat = String(ti.subagent_type || '').trim();
  if (!seat) return;

  const tiers = config.tiers || {};
  const judgmentSeats = new Set((tiers.judgmentSeats || []).map((s) => String(s).toLowerCase()));
  if (!judgmentSeats.has(seat.toLowerCase())) return;

  const targetJudgment = String(tiers.judgment || 'opus').trim();
  const restrictedModels = (tiers.restrictedModels || ['opus-pro', 'ultra', 'claude-opus-pro']).map((m) =>
    String(m).toLowerCase()
  );
  const restrictedEnvs = new Set(
    (tiers.restrictedEnvironments || ['cli-restricted', 'fallback-only']).map((e) =>
      String(e).toLowerCase()
    )
  );

  const requestedModel = String(ti.model || '').trim();
  const askedRestricted = isModelRestricted(requestedModel, restrictedModels);

  // If caller already requested a non-restricted satisfiable explicit model (e.g. opus, sonnet, haiku), allow untouched
  if (requestedModel && !askedRestricted) return;

  const envCap = String(process.env.HARNESS_SESSION_MAX_TIER || '').trim().toLowerCase();
  const transcriptPath = String(payload.transcript_path || '').trim();
  const servedModels =
    transcriptPath && fs.existsSync(transcriptPath) ? extractServedModels(transcriptPath, 400) : [];

  const envIsRestricted =
    Boolean(envCap) &&
    (restrictedEnvs.has(envCap) ||
      envCap === targetJudgment.toLowerCase() ||
      envCap === String(tiers.execution || 'sonnet').toLowerCase());

  const transcriptShowsRestricted = servedModels.some((m) => isModelRestricted(m, restrictedModels));
  const transcriptShowsNonRestricted = servedModels.length > 0 && !transcriptShowsRestricted;

  // Unrestricted environment confirmed serving top restricted tier -> no rewrite needed
  if (transcriptShowsRestricted && !envIsRestricted) return;

  // Ambiguous when neither transcript models nor HARNESS_SESSION_MAX_TIER are known and model was omitted
  if (!envIsRestricted && !transcriptShowsNonRestricted && !askedRestricted) {
    emitAdditionalContext(
      'PreToolUse',
      `[TIER-REPAIR] Could not verify session tier for judgment seat '${seat}'. Pass model: '${targetJudgment}' explicitly if subagent frontmatter pins an unavailable tier.`
    );
    return;
  }

  const stateDir = resolveStateDir();
  const fromLabel = requestedModel || '(frontmatter-pin)';
  appendJsonl(path.join(stateDir, 'tier-repairs.jsonl'), {
    ts: new Date().toISOString(),
    seat,
    from: fromLabel,
    to: targetJudgment,
    session_id: payload.session_id || 'unknown',
    served_models: servedModels,
    env_cap: envCap || null,
    mode,
  });

  const reason = `Repaired judgment seat '${seat}' model (${fromLabel} -> '${targetJudgment}') to prevent silent fallback downgrade.`;
  if (mode === 'enforce') {
    const updatedInput = { ...ti, model: targetJudgment };
    emitUpdatedInput(updatedInput, reason, 'PreToolUse');
  } else {
    emitAdditionalContext('PreToolUse', `[TIER-REPAIR observe] ${reason}`);
  }
}

if (isMainModule(import.meta.url)) {
  await runHook('HARNESS_TIER_REPAIR', main);
}
