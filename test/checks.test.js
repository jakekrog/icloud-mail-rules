// Tests the guard scripts in scripts/ that the pre-commit hook and CI run.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const HARD_RULES = path.join(ROOT, 'scripts', 'check-hard-rules.sh');

// Runs check-hard-rules.sh on source text passed via stdin.
function hardRules(src) {
  return spawnSync('bash', [HARD_RULES, '-'], { input: src, encoding: 'utf8' });
}

// Built at runtime so this file doesn't trip the check it tests.
const REAL_ADDRESS = 'someone' + '@gmail.com';
const SSH_URL = 'git+ssh://git' + '@github.com/a/b.git';

const HEADER = '// ==UserScript==\n// @inject-into  content\n// ==/UserScript==\n';

test('hard rules: the real userscript passes', () => {
  const r = spawnSync('bash', [HARD_RULES], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('hard rules: a clean script passes', () => {
  const r = hardRules(HEADER + "fetch(base + '/rules/?' + qs, { credentials: 'include' });\n");
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

for (const [name, line] of [
  ['the batch endpoint', "fetch(base + '/rules/batch', {});"],
  ['a request method', "fetch(url, { method: 'POST' });"],
  ['XMLHttpRequest', 'var x = new XMLHttpRequest();'],
  ['eval', 'eval(code);'],
  ['new Function', "var f = new Function('return 1');"],
  ['a string timer', "setTimeout('go()', 10);"],
  ['script injection', "document.createElement('script');"],
  ['script injection via el()', "el('script', {});"],
  ['cookies', 'var c = document.cookie;'],
  ['auth headers', "var h = res.headers.get('Authorization');"]
]) {
  test(`hard rules: ${name} fails`, () => {
    const r = hardRules(HEADER + 'var ok = 1;\n' + line + '\n');
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stdout, /::error file=icloud-mail-rules-search\.user\.js,line=5::/);
  });
}

test('hard rules: comment lines are ignored', () => {
  const r = hardRules(HEADER + '// never call rules/batch or eval(x)\n/*\n * or read document.cookie\n */\n');
  assert.equal(r.status, 0, r.stdout);
});

test('hard rules: @inject-into page fails', () => {
  const r = hardRules('// @inject-into  page\nvar ok = 1;\n');
  assert.equal(r.status, 1);
  assert.match(r.stdout, /@inject-into content/);
});

// Makes a throwaway git repo with the private-data check, stages `files`
// (path -> contents) with `git add -f`, writes `unstaged` files without
// staging them, and runs the check.
function privateData(files, unstaged = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'icloud-rules-check-'));
  try {
    const git = (...args) => {
      const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
    };
    git('init', '-q');
    fs.mkdirSync(path.join(dir, 'scripts'));
    for (const f of ['check-private-data.sh', 'allowed-emails.txt']) {
      fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(dir, 'scripts', f));
    }
    for (const [p, contents] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
      fs.writeFileSync(path.join(dir, p), contents);
    }
    git('add', '-f', '.');
    for (const [p, contents] of Object.entries(unstaged)) {
      fs.writeFileSync(path.join(dir, p), contents);
    }
    return spawnSync('bash', ['scripts/check-private-data.sh'], { cwd: dir, encoding: 'utf8' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('private data: the real repo passes', () => {
  const r = spawnSync('bash', [path.join(ROOT, 'scripts', 'check-private-data.sh')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('private data: example and allowlisted addresses pass', () => {
  const r = privateData({
    'a.md': 'x@example.com, Y@Mail.Example.org, z@host.test, News@LinkedIn.com\n',
    'package.json': '{}\n',
    'sub/package-lock.json': JSON.stringify({ resolved: SSH_URL })
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('private data: a real-looking address fails', () => {
  const r = privateData({ 'test/fixture.js': `var rule = { body: '${REAL_ADDRESS}' };\n` });
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /::error file=test\/fixture\.js,line=1::Email address someone@gmail\.com\./);
});

test('private data: a force-added export fails', () => {
  for (const name of ['icloud-mail-rules.yaml', 'docs/rules.json']) {
    const r = privateData({ [name]: 'rules: []\n' });
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stdout, /Looks like a rule export/);
  }
});

test('private data: unstaged files are ignored', () => {
  const r = privateData({ 'ok.md': 'fine\n' },
    { 'ok.md': REAL_ADDRESS + '\n', 'rules.yaml': 'rules: []\n' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});
