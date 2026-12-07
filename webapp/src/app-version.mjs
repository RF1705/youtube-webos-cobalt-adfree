/* eslint-env node */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SEMVER_CORE_RE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
const PREFIXED_SEMVER_RE = /^v\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
const SHORT_SHA_RE = /^[0-9a-f]{7,40}$/i;

function normalizePrefixedVersion(value) {
  const trimmed = String(value || '').trim();
  if (!trimmed) return '';
  if (PREFIXED_SEMVER_RE.test(trimmed)) return trimmed;
  if (SEMVER_CORE_RE.test(trimmed)) return `v${trimmed}`;
  return trimmed;
}

function stripLeadingV(value) {
  return String(value || '')
    .trim()
    .replace(/^v(?=\d+\.\d+\.\d+)/, '');
}

function normalizeShortSha(value) {
  const trimmed = String(value || '').trim();
  if (!trimmed || !SHORT_SHA_RE.test(trimmed)) return '';
  return trimmed.slice(0, 7).toLowerCase();
}

export function formatAppVersionLabel({
  explicitVersion = '',
  tag = '',
  baseVersion = '',
  shortSha = ''
} = {}) {
  const normalizedExplicit = normalizePrefixedVersion(explicitVersion);
  if (normalizedExplicit) {
    return normalizedExplicit;
  }

  const normalizedTag = normalizePrefixedVersion(tag);
  if (normalizedTag) {
    return normalizedTag;
  }

  const cleanBaseVersion = stripLeadingV(baseVersion);
  const normalizedSha = normalizeShortSha(shortSha);

  if (cleanBaseVersion && normalizedSha) {
    return `v${cleanBaseVersion}-dev (${normalizedSha})`;
  }
  if (normalizedSha) {
    return `dev (${normalizedSha})`;
  }
  if (cleanBaseVersion) {
    return `v${cleanBaseVersion}-dev`;
  }
  return 'dev';
}

function defaultExecGit(args, cwd) {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
  } catch {
    return '';
  }
}

function defaultReadJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

export function resolveAppVersion({
  env = process.env,
  webappDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
  execGit = defaultExecGit,
  readJson = defaultReadJson
} = {}) {
  const explicitVersion = String(env.YTAF_APP_VERSION || '').trim();
  if (explicitVersion) {
    return formatAppVersionLabel({ explicitVersion });
  }

  const repoRoot = path.resolve(webappDir, '..');
  const appinfo = readJson(path.join(repoRoot, 'starterless-cobalt', 'appinfo.json'));
  const webappPkg = readJson(path.join(webappDir, 'package.json'));

  const baseVersion =
    String(env.YTAF_PACKAGE_VERSION || '').trim() ||
    String(appinfo?.version || '').trim() ||
    String(webappPkg?.version || '').trim();

  let tag = '';
  if (env.GITHUB_REF_TYPE === 'tag' && env.GITHUB_REF_NAME) {
    tag = String(env.GITHUB_REF_NAME).trim();
  } else {
    const exactTag = execGit(['describe', '--tags', '--exact-match', 'HEAD'], repoRoot);
    if (exactTag) {
      const dirty = execGit(['status', '--porcelain'], repoRoot);
      if (!dirty) {
        tag = exactTag;
      }
    }
  }

  const shortSha =
    normalizeShortSha(env.YTAF_APP_COMMIT) ||
    normalizeShortSha(env.GITHUB_SHA) ||
    normalizeShortSha(execGit(['rev-parse', '--short=7', 'HEAD'], repoRoot));

  return formatAppVersionLabel({
    tag,
    baseVersion,
    shortSha
  });
}
