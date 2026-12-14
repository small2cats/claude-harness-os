import path from 'node:path';
import {
  readHookInput,
  emitAdditionalContext,
  runHook,
  isMainModule,
} from './lib/io.mjs';
import { resolveProjectDir, loadConfig, resolveHookMode } from './lib/config.mjs';
import { resolveStateDir, appendJsonl } from './lib/jsonl.mjs';

const DELIVERY_RE =
  /(?:SendMessage|\breport\s+(?:back\s+)?to\b|\bdeliver\b|\bwrite\s+(?:back\s+|findings\s+|output\s+|results\s+)?to\b|\bsend\b[^.]{0,60}\bto\s+(?:the\s+)?(?:main|lead|parent|dispatcher|coordinator)\b)/i;

export async function main() {
  const { ok, payload } = readHookInput();
  if (!ok || !payload) return;
  if (payload.tool_name && payload.tool_name !== 'Agent') return;

  const projectDir = resolveProjectDir(payload);
  const config = loadConfig(projectDir);
  const mode = resolveHookMode(config, 'dispatchDelivery', 'HARNESS_DISPATCH_DELIVERY');
  if (mode === 'off') return;

  const ti = payload.tool_input || {};
  const agentName = String(ti.name || '').trim();
  const childType = String(ti.subagent_type || '').trim();
  const prompt = String(ti.prompt || '').trim();

  const stateDir = resolveStateDir();
  const censusPath = path.join(stateDir, 'dispatch-delivery.jsonl');

  if (!agentName) {
    appendJsonl(censusPath, {
      ts: new Date().toISOString(),
      agent_name: '',
      child_type: childType,
      verdict: 'unnamed',
      nudged: false,
    });
    return;
  }

  if (!prompt) {
    appendJsonl(censusPath, {
      ts: new Date().toISOString(),
      agent_name: agentName,
      child_type: childType,
      verdict: 'no-prompt',
      nudged: false,
    });
    return;
  }

  if (DELIVERY_RE.test(prompt)) {
    appendJsonl(censusPath, {
      ts: new Date().toISOString(),
      agent_name: agentName,
      child_type: childType,
      verdict: 'has-delivery',
      nudged: false,
    });
    return;
  }

  appendJsonl(censusPath, {
    ts: new Date().toISOString(),
    agent_name: agentName,
    child_type: childType,
    verdict: 'nudged',
    nudged: true,
  });

  // Advisory only: never emit permissionDecision
  emitAdditionalContext(
    'PreToolUse',
    `[DISPATCH-DELIVERY] Named Agent '${agentName}' (${childType || 'worker'}) has no explicit delivery instruction. Include how '${agentName}' should report back (e.g., SendMessage, report back to lead, or write to a specific path).`
  );
}

if (isMainModule(import.meta.url)) {
  await runHook('HARNESS_DISPATCH_DELIVERY', main);
}
