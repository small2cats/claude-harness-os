#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCliArgs, isMainModule } from '../hooks/lib/io.mjs';
import { DEFAULT_CONFIG } from '../hooks/lib/config.mjs';
import { runEfficacyAudit } from '../tools/check-efficacy.mjs';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEMPLATES_ROOT = path.join(PACKAGE_ROOT, 'templates');

export const PROFILES = {
  minimal: [
    'bulk-admission-preflight.mjs',
    'destructive-git-guard.mjs',
    'checkpoint-guard.mjs',
    'snapshot-memory.mjs',
  ],
  solo: [
    'bulk-admission-preflight.mjs',
    'bulk-result-guard.mjs',
    'chat-readability-guard.mjs',
    'midturn-prose-guard.mjs',
    'destructive-git-guard.mjs',
    'checkpoint-guard.mjs',
    'snapshot-memory.mjs',
    'corpus-cap-guard.mjs',
    'rule-load-guard.mjs',
    'content-journal-hook.mjs',
  ],
  team: [
    'bulk-admission-preflight.mjs',
    'bulk-result-guard.mjs',
    'context-pressure-guard.mjs',
    'saturation-guard.mjs',
    'chat-readability-guard.mjs',
    'midturn-prose-guard.mjs',
    'destructive-git-guard.mjs',
    'checkpoint-guard.mjs',
    'snapshot-memory.mjs',
    'corpus-cap-guard.mjs',
    'rule-load-guard.mjs',
    'dispatch-delivery-guard.mjs',
    'judgment-seat-repair.mjs',
    'campaign-mode-guard.mjs',
    'runaway-watchdog.mjs',
    'content-journal-hook.mjs',
  ],
};

const ALL_RULES = [
  'conductor-doctrine.md',
  'session-decomposition.md',
  'closure-default.md',
  'receiver-protocol.md',
  'evidence-receipts.md',
  'quantitative-claims.md',
  'campaign-mode.md',
  'roles-rbac.md',
  'git-safety.md',
  'memory-hygiene.md',
];

const ALL_AGENTS = [
  'orchestrator.md',
  'builder.md',
  'reviewer.md',
  'researcher.md',
  'spec-writer.md',
  'auditor.md',
  'meta-rca.md',
  'evolver.md',
];

const ALL_COMMANDS = [
  'orchestrate.md',
  'spec.md',
  'audit.md',
  'issue.md',
  'overnight.md',
  'campaign.md',
];

const ALL_SKILLS = [
  'session-decomposition/SKILL.md',
  'overnight-run/SKILL.md',
  'vault-optimization/SKILL.md',
  'post-task-evolution/SKILL.md',
  'feedback-capture/SKILL.md',
  'ac-traceability/SKILL.md',
  'context-loading-gate/SKILL.md',
  'eod/SKILL.md',
];

export const PROFILE_TEMPLATES = {
  minimal: {
    rules: ['git-safety.md', 'memory-hygiene.md', 'evidence-receipts.md'],
    agents: ['builder.md', 'reviewer.md'],
    commands: ['audit.md', 'issue.md'],
    skills: ['context-loading-gate/SKILL.md', 'eod/SKILL.md'],
  },
  solo: {
    rules: ALL_RULES.filter((r) => r !== 'roles-rbac.md'),
    agents: ALL_AGENTS,
    commands: ALL_COMMANDS,
    skills: ALL_SKILLS.filter((s) => s !== 'feedback-capture/SKILL.md'),
  },
  team: {
    rules: ALL_RULES,
    agents: ALL_AGENTS,
    commands: ALL_COMMANDS,
    skills: ALL_SKILLS,
  },
};

const INITIAL_HANDOFF_STUB = [
  '# Session Handoff',
  '',
  'Updated at logical work-item boundaries so a cold start recovers directly from disk.',
  '',
  '## Active Work',
  '',
  '- Status: initialized (`claude-harness-os`)',
  '- Next step: review `CLAUDE.md` and `harness.config.json`, then run `node tools/check-efficacy.mjs`.',
  '',
  '## Verified Checks',
  '',
  '- Pending first session verification run.',
  '',
].join('\n');

function writeWithGuard(destPath, content, force, report) {
  const exists = fs.existsSync(destPath);
  if (exists && !force) {
    report.skipped.push(destPath);
    return;
  }
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.writeFileSync(destPath, content);
  if (exists) report.overwritten.push(destPath);
  else report.created.push(destPath);
}

function copyWithGuard(srcPath, destPath, force, report) {
  const buf = fs.readFileSync(srcPath);
  writeWithGuard(destPath, buf, force, report);
}

function buildProfileSettings(selectedHookSet, includeStatusline) {
  const tplSettingsPath = path.join(TEMPLATES_ROOT, 'settings.json');
  const srcSettings = JSON.parse(
    fs.readFileSync(
      fs.existsSync(tplSettingsPath)
        ? tplSettingsPath
        : path.join(PACKAGE_ROOT, '.claude', 'settings.json'),
      'utf8'
    )
  );
  const filteredHooks = {};

  for (const [eventName, blocks] of Object.entries(srcSettings.hooks || {})) {
    const keptBlocks = [];
    for (const block of blocks) {
      const keptCommands = [];
      for (const h of block.hooks || []) {
        const match = String(h.command || '').match(/hooks\/([A-Za-z0-9._-]+\.mjs)/);
        if (match && selectedHookSet.has(match[1])) {
          keptCommands.push(h);
        }
      }
      if (keptCommands.length > 0) {
        keptBlocks.push({ ...block, hooks: keptCommands });
      }
    }
    if (keptBlocks.length > 0) {
      filteredHooks[eventName] = keptBlocks;
    }
  }

  const out = {};
  for (const [key, val] of Object.entries(srcSettings)) {
    if (key.startsWith('_')) {
      out[key] = val;
    }
  }
  if (includeStatusline && srcSettings.statusLine) {
    out.statusLine = srcSettings.statusLine;
  }
  out.hooks = filteredHooks;
  return out;
}

function buildProfileConfig(selectedHookSet) {
  const tplCfgPath = path.join(TEMPLATES_ROOT, 'harness.config.json');
  const srcCfg = JSON.parse(
    fs.readFileSync(
      fs.existsSync(tplCfgPath) ? tplCfgPath : path.join(PACKAGE_ROOT, 'harness.config.json'),
      'utf8'
    )
  );
  const streams = (srcCfg.streams || []).filter((s) => {
    const prod = String(s.producer || '').replace(/^hooks\//, '');
    return selectedHookSet.has(prod);
  });
  return {
    ...DEFAULT_CONFIG,
    ...srcCfg,
    streams:
      streams.length > 0
        ? streams
        : [
            {
              name: 'harness-efficacy',
              log: 'efficacy.jsonl',
              producer: 'hooks/checkpoint-guard.mjs',
              consumer: 'tools/check-efficacy.mjs',
            },
          ],
  };
}

/**
 * Install claude-harness-os control-plane assets and profile-tiered starter templates into a target directory.
 */
export function initHarness(options = {}) {
  const targetDir = path.resolve(options.target || process.cwd());
  const profile = String(options.profile || 'team').toLowerCase();
  if (!PROFILES[profile]) {
    throw new Error(
      `Unknown profile '${profile}'. Valid profiles: ${Object.keys(PROFILES).join(', ')}`
    );
  }

  const force = Boolean(options.force);
  const includeStatusline = options.statusline !== false;
  const selectedHooks = PROFILES[profile];
  const selectedSet = new Set(selectedHooks);
  const profileTpls = PROFILE_TEMPLATES[profile];
  const report = {
    target: targetDir,
    profile,
    force,
    created: [],
    overwritten: [],
    skipped: [],
  };

  fs.mkdirSync(targetDir, { recursive: true });

  // 1. Copy hooks/lib/*
  const libDir = path.join(PACKAGE_ROOT, 'hooks', 'lib');
  for (const file of fs.readdirSync(libDir)) {
    if (!file.endsWith('.mjs')) continue;
    copyWithGuard(
      path.join(libDir, file),
      path.join(targetDir, 'hooks', 'lib', file),
      force,
      report
    );
  }

  // 2. Copy ONLY profile-selected hooks/*.mjs (avoids orphan hook warnings)
  for (const hookFile of selectedHooks) {
    copyWithGuard(
      path.join(PACKAGE_ROOT, 'hooks', hookFile),
      path.join(targetDir, 'hooks', hookFile),
      force,
      report
    );
  }

  // 3. Copy tools/*.mjs and tools/mutation-proof/run.mjs
  for (const file of fs.readdirSync(path.join(PACKAGE_ROOT, 'tools'))) {
    if (!file.endsWith('.mjs')) continue;
    copyWithGuard(
      path.join(PACKAGE_ROOT, 'tools', file),
      path.join(targetDir, 'tools', file),
      force,
      report
    );
  }
  copyWithGuard(
    path.join(PACKAGE_ROOT, 'tools', 'mutation-proof', 'run.mjs'),
    path.join(targetDir, 'tools', 'mutation-proof', 'run.mjs'),
    force,
    report
  );

  // 4. Write profile settings.json & harness.config.json
  const settingsObj = buildProfileSettings(selectedSet, includeStatusline);
  writeWithGuard(
    path.join(targetDir, '.claude', 'settings.json'),
    `${JSON.stringify(settingsObj, null, 2)}\n`,
    force,
    report
  );

  const configObj = buildProfileConfig(selectedSet);
  writeWithGuard(
    path.join(targetDir, 'harness.config.json'),
    `${JSON.stringify(configObj, null, 2)}\n`,
    force,
    report
  );

  // 5. Copy core starter constitution, output style, and initial memory anchor
  copyWithGuard(
    path.join(TEMPLATES_ROOT, 'CLAUDE.md'),
    path.join(targetDir, 'CLAUDE.md'),
    force,
    report
  );
  copyWithGuard(
    path.join(TEMPLATES_ROOT, 'output-styles', 'readable.md'),
    path.join(targetDir, '.claude', 'output-styles', 'readable.md'),
    force,
    report
  );
  writeWithGuard(
    path.join(targetDir, 'memory', 'session-handoff.md'),
    INITIAL_HANDOFF_STUB,
    force,
    report
  );

  // 6. Copy profile-tiered rules, agents, commands, and skills
  for (const ruleFile of profileTpls.rules) {
    copyWithGuard(
      path.join(TEMPLATES_ROOT, 'rules', ruleFile),
      path.join(targetDir, '.claude', 'rules', ruleFile),
      force,
      report
    );
  }
  for (const agentFile of profileTpls.agents) {
    copyWithGuard(
      path.join(TEMPLATES_ROOT, 'agents', agentFile),
      path.join(targetDir, '.claude', 'agents', agentFile),
      force,
      report
    );
  }
  for (const cmdFile of profileTpls.commands) {
    copyWithGuard(
      path.join(TEMPLATES_ROOT, 'commands', cmdFile),
      path.join(targetDir, '.claude', 'commands', cmdFile),
      force,
      report
    );
  }
  for (const skillRel of profileTpls.skills) {
    copyWithGuard(
      path.join(TEMPLATES_ROOT, 'skills', skillRel),
      path.join(targetDir, '.claude', 'skills', skillRel),
      force,
      report
    );
  }

  // 7. Verify efficacy across wired hooks and registered streams
  const efficacy = runEfficacyAudit(targetDir);

  return {
    ...report,
    efficacy_ok: efficacy.ok,
    efficacy_findings: efficacy.findings,
  };
}

export function main() {
  const { flags } = parseCliArgs();
  try {
    const result = initHarness({
      target: flags.target ? String(flags.target) : process.cwd(),
      profile: flags.profile ? String(flags.profile) : 'team',
      force: Boolean(flags.force),
      statusline: !Boolean(flags['no-statusline']),
    });

    if (flags.json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      process.stdout.write(
        `claude-harness-os init (${result.profile}) -> ${result.target}\n` +
          `  created: ${result.created.length}, overwritten: ${result.overwritten.length}, skipped: ${result.skipped.length}\n` +
          `  efficacy check: ${result.efficacy_ok ? 'PASS' : `FAIL (${result.efficacy_findings.length} finding(s))`}\n`
      );
    }
  } catch (err) {
    process.stderr.write(`init failed: ${err.message}\n`);
    process.exitCode = 1;
  }
}

if (isMainModule(import.meta.url)) {
  main();
}
