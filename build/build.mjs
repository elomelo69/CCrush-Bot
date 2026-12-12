// Build and validate the ccrush bot userscript.
//
//   node build/build.mjs              validate + write dist/
//   node build/build.mjs --bump patch bump the version, then build
//   node build/build.mjs --bump minor
//   node build/build.mjs --bump major
//
// package.json holds the version. The userscript header must match it.
// Output:
//   dist/ccrush-bot.user.js   install / raw download
//   dist/ccrush-bot.meta.js   the header only, for Tampermonkey update checks

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Script } from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src', 'ccrush-bot.user.js');
const DIST = path.join(ROOT, 'dist');
const OUT_USER = path.join(DIST, 'ccrush-bot.user.js');
const OUT_META = path.join(DIST, 'ccrush-bot.meta.js');
const PKG = path.join(ROOT, 'package.json');

const REQUIRED = ['@name', '@namespace', '@version', '@description', '@match', '@run-at', '@grant'];
const FORBIDDEN = ['@require', '@resource', '@noframes', '<script', '</script'];

function fail(message) {
  console.error('build: ' + message);
  process.exit(1);
}

function bumpVersion(version, kind) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!m) fail('package.json version is not x.y.z: ' + version);
  let [major, minor, patch] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (kind === 'major') { major++; minor = 0; patch = 0; }
  else if (kind === 'minor') { minor++; patch = 0; }
  else if (kind === 'patch') { patch++; }
  else fail('--bump needs patch, minor or major');
  return `${major}.${minor}.${patch}`;
}

function headerOf(code) {
  const open = code.indexOf('// ==UserScript==');
  if (open !== 0) fail('src/ccrush-bot.user.js must start with the ==UserScript== block');
  const close = code.indexOf('// ==/UserScript==');
  if (close < 0) fail('the ==UserScript== block is not closed');
  return { header: code.slice(0, close + '// ==/UserScript=='.length), body: code.slice(close + '// ==/UserScript=='.length) };
}

function headerValue(header, key) {
  const m = new RegExp('^//\\s*' + key.replace('@', '@') + '\\s+(.+)$', 'm').exec(header);
  return m ? m[1].trim() : null;
}

const bumpIndex = process.argv.indexOf('--bump');
const pkg = JSON.parse(readFileSync(PKG, 'utf8'));
let version = pkg.version;

if (bumpIndex >= 0) {
  const kind = process.argv[bumpIndex + 1];
  version = bumpVersion(version, kind);
  pkg.version = version;
}

let code = readFileSync(SRC, 'utf8');
const parts = headerOf(code);
let header = parts.header;
let body = parts.body;

if (!/^\s*'use strict';/m.test(body)) fail("the script body needs 'use strict';");

for (const key of REQUIRED) {
  if (!headerValue(header, key)) fail('header is missing ' + key);
}
if (headerValue(header, '@grant') !== 'none') fail('@grant must be none');
if (headerValue(header, '@run-at') !== 'document-start') fail('@run-at must be document-start');
if (!/@match\s+\*:\/\/\*\.facebook\.com\/\*/.test(header)) fail('@match must cover *://*.facebook.com/*');
for (const bad of FORBIDDEN) {
  if (header.includes(bad) || body.includes(bad)) fail('found forbidden text: ' + bad);
}

const srcVersion = headerValue(header, '@version');
if (srcVersion !== version) {
  if (bumpIndex >= 0) {
    header = header.replace(/^(\/\/\s*@version\s+).+$/m, '$1' + version);
    code = header + body;
    writeFileSync(SRC, code);
    writeFileSync(PKG, JSON.stringify(pkg, null, 2) + '\n');
    console.log('bumped to ' + version);
  } else {
    fail(`version mismatch: package.json ${version}, userscript ${srcVersion}. Run: npm run build:bump`);
  }
}

// Syntax check without running the code.
try {
  new Script(code, { filename: 'ccrush-bot.user.js' });
} catch (err) {
  fail('syntax error: ' + err.message);
}

const hash = createHash('sha256').update(code).digest('hex').slice(0, 16);
const stamp = new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC';

mkdirSync(DIST, { recursive: true });

const built = header + `\n// Build: ${version} on ${stamp} (sha256:${hash})\n` + body;
writeFileSync(OUT_USER, built);
writeFileSync(OUT_META, header + '\n');

const bytes = Buffer.byteLength(built, 'utf8');
console.log('source     ' + path.relative(ROOT, SRC) + ' (' + Buffer.byteLength(code, 'utf8') + ' bytes)');
console.log('wrote      ' + path.relative(ROOT, OUT_USER) + ' (' + bytes + ' bytes, sha256:' + hash + ')');
console.log('wrote      ' + path.relative(ROOT, OUT_META));
console.log('version    ' + version);
