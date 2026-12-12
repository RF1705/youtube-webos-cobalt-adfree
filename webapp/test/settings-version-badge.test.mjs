import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  formatAppVersionLabel,
  resolveAppVersion
} from '../src/app-version.mjs';
import { createSettingsHeader } from '../src/ui-header.mjs';

function createMockDocument() {
  function createElement(tagName) {
    const classes = new Set();
    const attributes = new Map();
    const children = [];

    return {
      tagName: tagName.toUpperCase(),
      children,
      textContent: '',
      classList: {
        add(cls) {
          classes.add(cls);
        },
        contains(cls) {
          return classes.has(cls);
        }
      },
      appendChild(child) {
        children.push(child);
        return child;
      },
      setAttribute(name, value) {
        attributes.set(name, String(value));
      },
      hasAttribute(name) {
        return attributes.has(name);
      },
      getAttribute(name) {
        return attributes.get(name);
      }
    };
  }

  return { createElement };
}

test('formatAppVersionLabel formats official release tags', () => {
  assert.equal(formatAppVersionLabel({ tag: 'v2.0.3' }), 'v2.0.3');
  assert.equal(formatAppVersionLabel({ tag: '2.0.3' }), 'v2.0.3');
  assert.equal(
    formatAppVersionLabel({ explicitVersion: 'v2.0.3', baseVersion: '2.0.7', shortSha: 'abc1234' }),
    'v2.0.3'
  );
});

test('formatAppVersionLabel formats beta and prerelease tags', () => {
  assert.equal(formatAppVersionLabel({ tag: 'v2.0.4-beta.1' }), 'v2.0.4-beta.1');
  assert.equal(formatAppVersionLabel({ tag: '2.0.7-beta' }), 'v2.0.7-beta');
});

test('formatAppVersionLabel formats untagged dev builds with short commit SHA', () => {
  assert.equal(
    formatAppVersionLabel({ baseVersion: '2.0.7', shortSha: 'abc1234def' }),
    'v2.0.7-dev (abc1234)'
  );
  assert.equal(
    formatAppVersionLabel({ shortSha: 'ABC1234' }),
    'dev (abc1234)'
  );
});

test('formatAppVersionLabel falls back cleanly when git and env metadata are unavailable', () => {
  assert.equal(formatAppVersionLabel({ baseVersion: '2.0.7' }), 'v2.0.7-dev');
  assert.equal(formatAppVersionLabel({}), 'dev');
});

test('resolveAppVersion distinguishes CI tags, local dirty tags, PR/branch builds, and missing metadata', () => {
  const releaseFromCiTag = resolveAppVersion({
    env: { GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: 'v2.0.3', GITHUB_SHA: '01577d3abcdef' },
    execGit: () => '',
    readJson: () => ({ version: '2.0.3' })
  });
  assert.equal(releaseFromCiTag, 'v2.0.3');

  const betaFromGitTag = resolveAppVersion({
    env: {},
    execGit: (args) => {
      if (args[0] === 'describe') return 'v2.0.4-beta.1';
      if (args[0] === 'status') return '';
      if (args[0] === 'rev-parse') return '1234567';
      return '';
    },
    readJson: () => ({ version: '2.0.4' })
  });
  assert.equal(betaFromGitTag, 'v2.0.4-beta.1');

  const dirtyTaggedCheckout = resolveAppVersion({
    env: {},
    execGit: (args) => {
      if (args[0] === 'describe') return 'v2.0.3';
      if (args[0] === 'status') return ' M webapp/src/ui.js';
      if (args[0] === 'rev-parse') return '01577d3';
      return '';
    },
    readJson: (filePath) =>
      filePath.endsWith('appinfo.json') ? { version: '2.0.7' } : { version: '0.3.1' }
  });
  assert.equal(dirtyTaggedCheckout, 'v2.0.7-dev (01577d3)');

  const prTestBuild = resolveAppVersion({
    env: {
      GITHUB_REF_TYPE: 'branch',
      GITHUB_REF_NAME: 'main',
      GITHUB_SHA: 'deadbeef1234',
      YTAF_PACKAGE_VERSION: '2.0.7'
    },
    execGit: () => '',
    readJson: () => null
  });
  assert.equal(prTestBuild, 'v2.0.7-dev (deadbee)');

  const noMetadataFallback = resolveAppVersion({
    env: {},
    execGit: () => '',
    readJson: () => null
  });
  assert.equal(noMetadataFallback, 'dev');
});

test('createSettingsHeader renders non-focusable version badge alongside title', () => {
  const doc = createMockDocument();
  const header = createSettingsHeader({
    doc,
    titleText: 'YouTube webOS Cobalt AdFree',
    version: 'v2.0.7-dev (01577d3)'
  });

  assert.equal(header.classList.contains('center'), true);
  assert.equal(header.children.length, 2);

  const [titleEl, versionEl] = header.children;
  assert.equal(titleEl.tagName, 'H1');
  assert.equal(titleEl.textContent, 'YouTube webOS Cobalt AdFree');

  assert.equal(versionEl.tagName, 'SPAN');
  assert.equal(versionEl.classList.contains('ytaf-ui-version'), true);
  assert.equal(versionEl.textContent, 'v2.0.7-dev (01577d3)');
  assert.equal(versionEl.hasAttribute('tabindex'), false);
  assert.equal(versionEl.tabIndex, undefined);
});

test('createSettingsHeader omits version badge when version is empty', () => {
  const doc = createMockDocument();
  const header = createSettingsHeader({
    doc,
    titleText: 'YouTube webOS Cobalt AdFree',
    version: ''
  });

  assert.equal(header.children.length, 1);
  assert.equal(header.children[0].tagName, 'H1');
});

test('version badge CSS rules avoid unsupported Cobalt 23.lts.6 features and support OLED theme', () => {
  const uiCss = readFileSync(new URL('../src/ui.css', import.meta.url), 'utf8');
  const oledCss = readFileSync(new URL('../src/oled-black-theme.css', import.meta.url), 'utf8');

  const oledCssWithoutComments = oledCss.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(uiCss, /\.ytaf-ui-container\s+\.ytaf-ui-version\s*\{/);
  assert.match(oledCss, /html\.ytaf-oled-black\s+\.ytaf-ui-container\s+\.ytaf-ui-version\s*\{/);
  assert.doesNotMatch(oledCssWithoutComments, /:has\(|backdrop-filter/);
});
