import path from 'node:path';
import {
  readHookInput,
  parseCliArgs,
  emitDeny,
  emitAdditionalContext,
  runHook,
  isMainModule,
} from './lib/io.mjs';
import { resolveProjectDir, loadConfig, resolveHookMode } from './lib/config.mjs';
import { readJsonSafe } from './lib/jsonl.mjs';
import { relativeToProject } from './lib/paths.mjs';

const META_FREEZE_RE = /^\.claude\/(?:rules|skills|agents|commands)\//i;

export async function main() {
  const { flags } = parseCliArgs();
  const { ok, payload } = readHookInput();
  const safePayload = ok && payload ? payload : {};

  const projectDir = resolveProjectDir(safePayload);
  const config = loadConfig(projectDir);
  const mode = resolveHookMode(config, 'campaignMode', 'HARNESS_CAMPAIGN_MODE');
  if (mode === 'off') return;

  const stateRel = config.hooks?.campaignMode?.statePath || '.claude/campaign-state.json';
  const statePath = path.resolve(projectDir, stateRel);
  const state = readJsonSafe(statePath, null);
  if (!state) return;

  const isActive = Boolean(state.active || state.campaign_active);
  if (!isActive) return;

  const queuePath = String(
    state.improveQueuePath || state.improve_queue_path || 'memory/improve-queue.md'
  );
  const campaignLabel = String(state.campaignId || state.campaign_id || 'active-campaign');
  const eventHint = String(
    flags.mode ||
      safePayload.hook_event_name ||
      (safePayload.tool_name ? 'PreToolUse' : 'SessionStart')
  ).toLowerCase();

  if (eventHint === 'sessionstart') {
    emitAdditionalContext(
      'SessionStart',
      `[CAMPAIGN MODE ACTIVE: ${campaignLabel}] Meta-edits under .claude/{rules,skills,agents,commands}/** are frozen; queue non-critical harness improvements into '${queuePath}'.`
    );
    return;
  }

  // PreToolUse Edit|Write|MultiEdit
  if (process.env.HARNESS_CAMPAIGN_OVERRIDE === '1') return;

  const toolName = String(safePayload.tool_name || '');
  if (toolName && !['Edit', 'Write', 'MultiEdit'].includes(toolName)) return;

  const filePath = String(safePayload.tool_input?.file_path || '').trim();
  if (!filePath) return;

  const rel = relativeToProject(projectDir, filePath);
  if (!rel || !META_FREEZE_RE.test(rel)) return;

  const reason = `[CAMPAIGN MODE] Meta-edit to '${rel}' blocked while campaign '${campaignLabel}' is active. Log improvement proposals in '${queuePath}' (or set HARNESS_CAMPAIGN_OVERRIDE=1 for critical fixes).`;
  if (mode === 'enforce') {
    emitDeny(reason, 'PreToolUse');
  } else {
    emitAdditionalContext('PreToolUse', reason);
  }
}

if (isMainModule(import.meta.url)) {
  await runHook('HARNESS_CAMPAIGN_MODE', main);
}
