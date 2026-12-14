import fs from 'node:fs';
import path from 'node:path';
import { parseCliArgs, isMainModule } from '../hooks/lib/io.mjs';
import { loadConfig, resolveProjectDir } from '../hooks/lib/config.mjs';
import { readJsonSafe } from '../hooks/lib/jsonl.mjs';
import { toPosixPath } from '../hooks/lib/paths.mjs';

export const VALID_HOOK_EVENTS = new Set([
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PermissionRequest',
  'PostToolUse',
  'PostToolUseFailure',
  'Notification',
  'SubagentStart',
  'SubagentStop',
  'Stop',
  'TeammateIdle',
  'TaskCompleted',
  'PreCompact',
  'SessionEnd',
]);

function extractHookScriptRefs(commandStr) {
  const refs = [];
  const norm = toPosixPath(String(commandStr || ''));
  const re = /(?:^|[\s"'/$={}])(hooks\/[A-Za-z0-9._-]+\.mjs)\b/g;
  let match;
  while ((match = re.exec(norm)) !== null) {
    refs.push(match[1]);
  }
  return refs;
}

/**
 * Run 4 self-auditing efficacy checks across hooks/, .claude/settings.json, and harness.config.json.
 */
export function runEfficacyAudit(projectDir = resolveProjectDir()) {
  const absRoot = path.resolve(projectDir);
  const findings = [];

  const settingsPath = path.join(absRoot, '.claude', 'settings.json');
  const settings = readJsonSafe(settingsPath, null);
  const hooksDir = path.join(absRoot, 'hooks');

  const diskHooks = fs.existsSync(hooksDir)
    ? fs
        .readdirSync(hooksDir, { withFileTypes: true })
        .filter((e) => e.isFile() && e.name.endsWith('.mjs'))
        .map((e) => `hooks/${e.name}`)
        .sort()
    : [];

  const referencedHooks = new Set();

  if (!settings || typeof settings !== 'object') {
    findings.push({
      check: 'settings-missing',
      severity: 'error',
      message: `Missing or invalid settings file at ${settingsPath}`,
    });
  } else {
    const hooksObj = settings.hooks;
    if (!hooksObj || typeof hooksObj !== 'object' || Array.isArray(hooksObj)) {
      findings.push({
        check: 'invalid-hooks-object',
        severity: 'error',
        message: 'settings.json must contain a "hooks" object.',
      });
    } else {
      // Check 3: Reject _comment or non-event keys directly inside settings.hooks
      for (const [eventKey, entries] of Object.entries(hooksObj)) {
        if (!VALID_HOOK_EVENTS.has(eventKey) || eventKey.startsWith('_')) {
          findings.push({
            check: 'invalid-hooks-key',
            severity: 'error',
            key: eventKey,
            message: `Non-event or comment key '${eventKey}' directly inside settings.json.hooks silently drops hook bindings.`,
          });
          continue;
        }
        if (!Array.isArray(entries)) {
          findings.push({
            check: 'invalid-hooks-entries',
            severity: 'error',
            key: eventKey,
            message: `Event '${eventKey}' in settings.json.hooks must map to an array.`,
          });
          continue;
        }

        for (const matcherBlock of entries) {
          if (!matcherBlock || typeof matcherBlock !== 'object') continue;
          for (const k of Object.keys(matcherBlock)) {
            if (k.startsWith('_')) {
              findings.push({
                check: 'invalid-hooks-key',
                severity: 'error',
                key: `${eventKey}.${k}`,
                message: `Nested comment key '${k}' inside ${eventKey} matcher block.`,
              });
            }
          }
          const hookList = Array.isArray(matcherBlock.hooks) ? matcherBlock.hooks : [];
          for (const h of hookList) {
            if (!h || typeof h !== 'object') continue;
            const refs = extractHookScriptRefs(h.command || '');
            for (const ref of refs) {
              referencedHooks.add(ref);
              // Check 2: Verify every referenced hook script exists on disk
              const fullHookPath = path.join(absRoot, ref);
              if (!fs.existsSync(fullHookPath)) {
                findings.push({
                  check: 'missing-hook-script',
                  severity: 'error',
                  event: eventKey,
                  path: ref,
                  message: `Hook path '${ref}' configured under ${eventKey} does not exist on disk.`,
                });
              }
            }
          }
        }
      }
    }
  }

  // Check 1: Every hooks/*.mjs file is referenced in settings.json (zero orphan hooks)
  for (const hookRel of diskHooks) {
    if (!referencedHooks.has(hookRel)) {
      findings.push({
        check: 'orphan-hook',
        severity: 'error',
        file: hookRel,
        message: `Orphan hook '${hookRel}' exists on disk but is not wired in .claude/settings.json.`,
      });
    }
  }

  // Check 4: Every registered state/invariant stream has a named existing consumer tool or rule
  const config = loadConfig(absRoot);
  const streams = Array.isArray(config.streams) ? config.streams : [];
  if (streams.length === 0) {
    findings.push({
      check: 'missing-streams-registry',
      severity: 'error',
      message: 'harness.config.json has no registered streams.',
    });
  } else {
    for (const s of streams) {
      const streamName = String(s?.name || '(unnamed)');
      const consumerRel = String(s?.consumer || '').trim();
      if (!consumerRel) {
        findings.push({
          check: 'unconsumed-stream',
          severity: 'error',
          stream: streamName,
          message: `Registered stream '${streamName}' has no named consumer.`,
        });
      } else {
        const consumerAbs = path.resolve(absRoot, consumerRel);
        if (!fs.existsSync(consumerAbs)) {
          findings.push({
            check: 'unconsumed-stream',
            severity: 'error',
            stream: streamName,
            consumer: consumerRel,
            message: `Stream '${streamName}' points to missing consumer '${consumerRel}'.`,
          });
        }
      }
    }
  }

  return {
    ok: findings.length === 0,
    project_dir: absRoot,
    disk_hooks: diskHooks.length,
    referenced_hooks: referencedHooks.size,
    streams_checked: streams.length,
    findings,
  };
}

export function main() {
  const { flags } = parseCliArgs();
  const projectDir = flags['project-dir']
    ? path.resolve(String(flags['project-dir']))
    : resolveProjectDir();
  const result = runEfficacyAudit(projectDir);

  if (flags.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else if (result.ok) {
    process.stdout.write(
      `EFFICACY PASS: ${result.disk_hooks} hooks wired, 0 orphans, 0 missing scripts, 0 invalid keys, ${result.streams_checked} streams consumed.\n`
    );
  } else {
    process.stdout.write(`EFFICACY FAIL: ${result.findings.length} finding(s):\n`);
    for (const f of result.findings) {
      process.stdout.write(`  - [${f.check}] ${f.message}\n`);
    }
  }

  if (!result.ok) {
    process.exitCode = 1;
  }
}

if (isMainModule(import.meta.url)) {
  main();
}
