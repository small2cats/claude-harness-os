import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_CONFIG = {
  schemaVersion: 1,
  tiers: {
    judgment: 'opus',
    execution: 'sonnet',
    fast: 'haiku',
    judgmentSeats: ['reviewer', 'auditor', 'spec-writer', 'meta-rca', 'evolver'],
    restrictedModels: ['opus-pro', 'ultra', 'claude-opus-pro'],
    restrictedEnvironments: ['cli-restricted', 'fallback-only'],
  },
  hooks: {
    bulkAdmission: {
      mode: 'enforce',
      maxReadBytes: 20480,
    },
    bulkResult: {
      mode: 'observe',
      warnBytes: 20480,
      severeBytes: 102400,
      skipSubagents: true,
    },
    contextPressure: {
      mode: 'enforce',
      absoluteCeiling: 150000,
      pctThreshold: 0.65,
      contextWindow: 200000,
      throttleSeconds: 45,
    },
    saturation: {
      mode: 'observe',
      minDirectCalls: 12,
      maxTrivialCalls: 2,
      minSpawnedForOverDelegation: 3,
      trivialRatio: 0.5,
      cooldownSeconds: 1200,
      orchestratorSeats: ['orchestrator', 'lead', 'coordinator'],
    },
    chatReadability: {
      mode: 'observe',
      baseMaxWords: 220,
      perExtraAskWords: 40,
      maxSentenceWords: 25,
      maxHeadings: 2,
      allowedExternalKeyPattern: '^(?:TASK|TICKET|ISSUE|DOC)-\\d+$',
    },
    midturnProse: {
      mode: 'observe',
      maxFragments: 3,
      maxMidturnWords: 120,
    },
    destructiveGit: {
      mode: 'enforce',
      protectedBranches: ['main', 'master', 'release', 'production'],
    },
    checkpoint: {
      mode: 'enforce',
      maxMinutesSinceMemoryUpdate: 60,
      cooldownSeconds: 3600,
      staleHandoffHours: 4,
      memoryFile: 'memory/session-handoff.md',
      memoryDir: 'memory',
    },
    snapshotMemory: {
      mode: 'enforce',
      memoryDir: 'memory',
      retentionDays: 14,
      maxSnapshots: 30,
      maxFileBytes: 262144,
      excludeLargeFiles: ['audit-session-log.md', 'cross-cutting-index.md', 'pattern-library.md'],
    },
    corpusCap: {
      mode: 'enforce',
      bytesPerToken: 2.4,
      alwaysLoadedMaxTokens: 12000,
      onDemandMaxTokens: 25000,
      descriptionsMaxTokens: 6000,
    },
    ruleLoad: {
      mode: 'enforce',
      rules: [],
    },
    dispatchDelivery: {
      mode: 'observe',
    },
    judgmentSeat: {
      mode: 'enforce',
    },
    campaignMode: {
      mode: 'enforce',
      statePath: '.claude/campaign-state.json',
    },
    runawayWatchdog: {
      mode: 'observe',
      maxTurns: 120,
      maxHours: 6,
    },
    contentJournal: {
      mode: 'enforce',
      journalDir: 'memory/.content-journal',
      hotGlobs: ['memory/**/*.md', 'memory/**/*.json', 'harness.config.json', '.claude/settings.json'],
    },
  },
  graduation: {
    minHits: 10,
    hooks: {
      saturation: { log: 'saturation-observe.jsonl', predicate_changed_at: '2026-01-01T00:00:00.000Z' },
      'bulk-admission': { log: 'bulk-admission.jsonl', predicate_changed_at: '2026-01-01T00:00:00.000Z' },
      'bulk-result': { log: 'bulk-result.jsonl', predicate_changed_at: '2026-01-01T00:00:00.000Z' },
      runaway: { log: 'runaway-observe.jsonl', predicate_changed_at: '2026-01-01T00:00:00.000Z' },
    },
  },
  streams: [],
};

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * Recursively merge plain objects without mutating inputs.
 * @param {Record<string, any>} base
 * @param {Record<string, any>} override
 * @returns {Record<string, any>}
 */
export function deepMerge(base, override) {
  const out = { ...base };
  if (!isPlainObject(override)) return out;
  for (const [k, v] of Object.entries(override)) {
    if (isPlainObject(v) && isPlainObject(out[k])) {
      out[k] = deepMerge(out[k], v);
    } else if (Array.isArray(v)) {
      out[k] = [...v];
    } else if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

/**
 * Resolve project root directory from environment, hook payload, or cwd.
 * @param {Record<string, any> | null} [payload]
 * @returns {string}
 */
export function resolveProjectDir(payload = null) {
  const candidate =
    process.env.CLAUDE_PROJECT_DIR ||
    payload?.cwd ||
    payload?.workspace?.project_dir ||
    process.cwd();
  return path.resolve(candidate);
}

/**
 * Load <projectDir>/harness.config.json merged onto DEFAULT_CONFIG (fail-open).
 * @param {string} [projectDir]
 * @returns {typeof DEFAULT_CONFIG & Record<string, any>}
 */
export function loadConfig(projectDir = resolveProjectDir()) {
  const cfgPath = path.join(projectDir, 'harness.config.json');
  try {
    if (!fs.existsSync(cfgPath)) {
      return deepMerge(DEFAULT_CONFIG, {});
    }
    const raw = fs.readFileSync(cfgPath, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    return deepMerge(DEFAULT_CONFIG, parsed);
  } catch {
    return deepMerge(DEFAULT_CONFIG, {});
  }
}

/**
 * Resolve effective hook mode ('off' | 'observe' | 'enforce') with env override.
 * @param {Record<string, any>} config
 * @param {string} hookKey
 * @param {string} [envKey]
 * @returns {'off' | 'observe' | 'enforce'}
 */
export function resolveHookMode(config, hookKey, envKey = '') {
  if (envKey && process.env[envKey] === '0') return 'off';
  if (envKey) {
    const envMode = (process.env[`${envKey}_MODE`] || '').trim().toLowerCase();
    if (envMode === 'off' || envMode === 'observe' || envMode === 'enforce') {
      return envMode;
    }
  }
  const configured = String(config?.hooks?.[hookKey]?.mode || 'observe').trim().toLowerCase();
  if (configured === 'off' || configured === 'observe' || configured === 'enforce') {
    return configured;
  }
  return 'observe';
}
