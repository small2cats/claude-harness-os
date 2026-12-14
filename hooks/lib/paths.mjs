import path from 'node:path';

/**
 * Normalize OS path separators to POSIX forward slashes.
 * Handles Windows drive paths cleanly even when invoked on Linux/macOS.
 * @param {string} rawPath
 * @returns {string}
 */
export function toPosixPath(rawPath) {
  if (typeof rawPath !== 'string') return '';
  let normalized = rawPath.trim().replace(/\\/g, '/').replace(/\/{2,}/g, '/');
  if (normalized.length > 1 && normalized.endsWith('/')) {
    normalized = normalized.slice(0, -1);
  }
  return normalized;
}

function isWindowsDrivePath(p) {
  return /^[A-Za-z]:\//.test(p);
}

/**
 * Compute a normalized POSIX path relative to projectDir, or null if outside projectDir.
 * Supports Windows drive-letter paths cross-platform for testing and runtime normalization.
 * @param {string} projectDir
 * @param {string} filePath
 * @returns {string | null}
 */
export function relativeToProject(projectDir, filePath) {
  if (!projectDir || !filePath) return null;
  const rawFile = filePath.trim();
  if (!rawFile) return null;

  const rawRootPosix = toPosixPath(projectDir);
  const rawPosixFile = toPosixPath(rawFile);

  if (isWindowsDrivePath(rawPosixFile) && process.platform !== 'win32') {
    const cleanFile = path.posix.normalize(rawPosixFile);
    const cleanRoot = isWindowsDrivePath(rawRootPosix)
      ? path.posix.normalize(rawRootPosix)
      : toPosixPath(path.resolve(projectDir));
    if (isWindowsDrivePath(cleanRoot)) {
      const rootLow = cleanRoot.toLowerCase();
      const fileLow = cleanFile.toLowerCase();
      if (fileLow === rootLow) return '';
      const prefix = rootLow.endsWith('/') ? rootLow : `${rootLow}/`;
      if (fileLow.startsWith(prefix)) {
        return cleanFile.slice(prefix.length);
      }
    }
    return null;
  }

  const absRoot = path.resolve(projectDir);
  const absFile = path.isAbsolute(rawFile) ? path.resolve(rawFile) : path.resolve(absRoot, rawFile);

  if (process.platform === 'win32') {
    const relWin = path.win32.relative(absRoot.toLowerCase(), absFile.toLowerCase());
    if (!relWin || (!relWin.startsWith('..') && !path.win32.isAbsolute(relWin))) {
      // Preserve original casing from absFile
      const sliceLen = absFile.length - absRoot.length;
      if (sliceLen === 0) return '';
      return toPosixPath(path.win32.relative(absRoot, absFile));
    }
    return null;
  }

  const rel = path.relative(absRoot, absFile);
  if (rel === '') return '';
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return toPosixPath(rel);
}

/**
 * Convert a glob pattern into an anchored RegExp matching POSIX paths.
 * Supports **, *, ?, and simple {a,b} brace alternatives.
 * @param {string} pattern
 * @returns {RegExp}
 */
export function globToRegExp(pattern) {
  const norm = toPosixPath(pattern).replace(/^\.\//, '');
  let re = '^';
  let i = 0;

  while (i < norm.length) {
    const ch = norm[i];
    if (ch === '*') {
      if (norm[i + 1] === '*') {
        if (norm[i + 2] === '/') {
          re += '(?:.+/)?';
          i += 3;
          continue;
        }
        re += '.*';
        i += 2;
        continue;
      }
      re += '[^/]*';
      i += 1;
      continue;
    }
    if (ch === '?') {
      re += '[^/]';
      i += 1;
      continue;
    }
    if (ch === '{') {
      const close = norm.indexOf('}', i);
      if (close !== -1) {
        const parts = norm
          .slice(i + 1, close)
          .split(',')
          .map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
        re += `(?:${parts.join('|')})`;
        i = close + 1;
        continue;
      }
    }
    if (/[.*+?^${}()|[\]\\]/.test(ch)) {
      re += `\\${ch}`;
    } else {
      re += ch;
    }
    i += 1;
  }

  re += '$';
  return new RegExp(re);
}

/**
 * Test whether a relative/POSIX path matches a glob pattern.
 * @param {string} pattern
 * @param {string} targetPath
 * @returns {boolean}
 */
export function matchGlob(pattern, targetPath) {
  if (!pattern || !targetPath) return false;
  const cleanTarget = toPosixPath(targetPath).replace(/^\.\//, '');
  return globToRegExp(pattern).test(cleanTarget);
}

/**
 * Test whether targetPath matches any pattern in a glob list.
 * @param {string[]} patterns
 * @param {string} targetPath
 * @returns {boolean}
 */
export function matchesAnyGlob(patterns, targetPath) {
  if (!Array.isArray(patterns) || patterns.length === 0) return false;
  return patterns.some((pat) => matchGlob(pat, targetPath));
}

function unquoteYamlScalar(str) {
  const trimmed = str.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/**
 * Parse minimal YAML frontmatter from a Markdown file (`description`, `paths`).
 * @param {string} markdownText
 * @returns {{ hasFrontmatter: boolean, description: string, paths: string[], body: string }}
 */
export function parseFrontmatter(markdownText) {
  const text = String(markdownText || '').replace(/^\uFEFF/, '');
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) {
    return { hasFrontmatter: false, description: '', paths: [], body: text };
  }

  const fmText = match[1];
  const body = match[2] || '';
  const lines = fmText.split(/\r?\n/);

  let description = '';
  const paths = [];
  let currentKey = null;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    if (currentKey === 'paths' && trimmed.startsWith('-')) {
      const item = unquoteYamlScalar(trimmed.slice(1));
      if (item) paths.push(item);
      continue;
    }

    const kv = rawLine.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv) {
      currentKey = null;
      continue;
    }

    const key = kv[1].toLowerCase();
    const val = kv[2].trim();
    currentKey = key;

    if (key === 'description') {
      description = unquoteYamlScalar(val);
    } else if (key === 'paths') {
      if (val.startsWith('[') && val.endsWith(']')) {
        const inner = val.slice(1, -1).trim();
        if (inner) {
          for (const part of inner.split(',')) {
            const clean = unquoteYamlScalar(part);
            if (clean) paths.push(clean);
          }
        }
        currentKey = null;
      } else if (val && !val.startsWith('#')) {
        const clean = unquoteYamlScalar(val);
        if (clean) paths.push(clean);
        currentKey = null;
      }
    }
  }

  return { hasFrontmatter: true, description, paths, body };
}
