import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { compareVersions as tsCompareVersions } from '../src/lib/updates.ts';

const require = createRequire(import.meta.url);
const { compareVersions: cjsCompareVersions } = require('../electron/backend.cjs');

const ROOT = path.resolve(import.meta.dirname, '..');

describe('cross-layer integrity', () => {
  test('app version matches across package.json, build.gradle, and BoomSharePlugin.java', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const gradle = fs.readFileSync(path.join(ROOT, 'android/app/build.gradle'), 'utf8');
    const plugin = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/boomshare/app/BoomSharePlugin.java'), 'utf8');

    const gradleMatch = gradle.match(/versionName\s+"([^"]+)"/);
    assert.ok(gradleMatch, 'versionName missing in android/app/build.gradle');
    assert.equal(gradleMatch[1], pkg.version);

    const fallbackVersions = [...plugin.matchAll(/return\s+"(\d+\.\d+\.\d+)";/g)].map((m) => m[1]);
    assert.ok(fallbackVersions.length > 0);
    for (const version of fallbackVersions) {
      assert.equal(version, pkg.version);
    }
  });

  test('electron main.cjs and preload.cjs IPC invoke channels match exactly', () => {
    const main = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
    const preload = fs.readFileSync(path.join(ROOT, 'electron/preload.cjs'), 'utf8');

    const handled = new Set([...main.matchAll(/ipcMain\.handle\('(boom:[^']+)'/g)].map((m) => m[1]));
    const invoked = new Set([...preload.matchAll(/invoke\('(boom:[^']+)'/g)].map((m) => m[1]));

    assert.deepEqual([...invoked].filter((ch) => !handled.has(ch)), []);
    assert.deepEqual([...handled].filter((ch) => !invoked.has(ch)), []);
  });

  test('src/styles.css has zero undefined CSS custom properties and no duplicate keyframes', () => {
    const css = fs.readFileSync(path.join(ROOT, 'src/styles.css'), 'utf8');
    const theme = fs.readFileSync(path.join(ROOT, 'src/lib/theme.ts'), 'utf8');

    const defined = new Set([...css.matchAll(/--([a-z0-9-]+)\s*:/g)].map((m) => m[1]));
    for (const m of theme.matchAll(/\['([a-z0-9-]+)'/g)) defined.add(m[1]);
    for (const envVar of ['shadow', 'safe-area-inset-top', 'safe-area-inset-bottom', 'safe-area-inset-left', 'safe-area-inset-right']) {
      defined.add(envVar);
    }

    const used = [...new Set([...css.matchAll(/var\(--([a-z0-9-]+)/g)].map((m) => m[1]))];
    assert.deepEqual(used.filter((name) => !defined.has(name)), []);

    const keyframes = [...css.matchAll(/@keyframes\s+([a-zA-Z0-9_-]+)/g)].map((m) => m[1]);
    assert.equal(new Set(keyframes).size, keyframes.length, 'duplicate @keyframes detected');
  });

  test('backend.cjs and updates.ts compareVersions match on semver matrix', () => {
    const pairs = [
      ['1.2.2', '1.2.2'],
      ['v1.2.3', '1.2.2'],
      ['1.2.2', '1.2.3'],
      ['1.10.0', '1.2.9'],
      ['1.2.3-beta.1', '1.2.3'],
      ['1.2.3-alpha.1', '1.2.3-beta.1'],
      ['1.2.3-rc.2', '1.2.3-rc.10'],
      ['1.2.3-alpha', '1.2.3-alpha.1'],
      ['1.2.3+build.1', '1.2.3+build.2'],
    ];
    for (const [a, b] of pairs) {
      assert.equal(cjsCompareVersions(a, b), tsCompareVersions(a, b), `mismatch for ${a} vs ${b}`);
    }
  });

  test('all Android Java sources have balanced braces, parens, strings, and comments', () => {
    const dir = path.join(ROOT, 'android/app/src/main/java/com/boomshare/app');
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.java'));
    assert.ok(files.length >= 4);
    for (const file of files) {
      const s = fs.readFileSync(path.join(dir, file), 'utf8');
      let braces = 0;
      let parens = 0;
      let inStr = false;
      let inChr = false;
      let inLine = false;
      let inBlk = false;
      for (let i = 0; i < s.length; i += 1) {
        const c = s[i];
        const n = s[i + 1];
        if (inLine) {
          if (c === '\n') inLine = false;
          continue;
        }
        if (inBlk) {
          if (c === '*' && n === '/') {
            inBlk = false;
            i += 1;
          }
          continue;
        }
        if (inStr) {
          if (c === '\\') {
            i += 1;
            continue;
          }
          if (c === '"') inStr = false;
          continue;
        }
        if (inChr) {
          if (c === '\\') {
            i += 1;
            continue;
          }
          if (c === "'") inChr = false;
          continue;
        }
        if (c === '/' && n === '/') {
          inLine = true;
          i += 1;
          continue;
        }
        if (c === '/' && n === '*') {
          inBlk = true;
          i += 1;
          continue;
        }
        if (c === '"') inStr = true;
        else if (c === "'") inChr = true;
        else if (c === '{') braces += 1;
        else if (c === '}') braces -= 1;
        else if (c === '(') parens += 1;
        else if (c === ')') parens -= 1;
      }
      assert.equal(braces, 0, `${file}: unbalanced braces`);
      assert.equal(parens, 0, `${file}: unbalanced parens`);
      assert.equal(inStr || inChr || inBlk, false, `${file}: unclosed literal or comment`);
    }
  });
});
