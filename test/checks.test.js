// Tests the scripts in scripts/ that the git hooks and CI run.
'use strict';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const HARD_RULES = path.join(ROOT, 'scripts', 'check-hard-rules.sh');
const RELEASE_NOTES = path.join(ROOT, 'scripts', 'release-notes.sh');

// Built at runtime so this file doesn't trip the check it tests.
const REAL_ADDRESS = 'someone' + '@gmail.com';
const SSH_URL = 'git+ssh://git' + '@github.com/a/b.git';

// Runs check-hard-rules.sh on source text passed via stdin.
function hardRules(src) {
  return spawnSync('bash', [HARD_RULES, '-'], { input: src, encoding: 'utf8' });
}

// A minimal header that passes every header rule. HEADER_LINES lets tests
// say which line a code problem is on.
const HEADER_FIELDS = [
  '// @match        https://www.icloud.com/applications/mail2/*',
  '// @grant        none',
  '// @inject-into  content'
];
const header = (fields = HEADER_FIELDS) => ['// ==UserScript==', ...fields, '// ==/UserScript=='].join('\n') + '\n';
const HEADER = header();
const HEADER_LINES = HEADER_FIELDS.length + 2;

describe('check-hard-rules.sh', () => {
  test('accepts the real userscript', () => {
    const r = spawnSync('bash', [HARD_RULES], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
  });

  test('accepts a clean script', () => {
    const r = hardRules(HEADER + "fetch(base + '/rules/?' + qs, { credentials: 'include' });\n");
    assert.equal(r.status, 0, r.stdout + r.stderr);
  });

  test('ignores comment lines', () => {
    const r = hardRules(HEADER + '// never call rules/batch or eval(x)\n/*\n * or read document.cookie\n */\n');
    assert.equal(r.status, 0, r.stdout);
  });

  describe('code', () => {
    for (const [name, line] of [
      ['the batch endpoint', "fetch(base + '/rules/batch', {});"],
      ['a request method', "fetch(url, { method: 'POST' });"],
      ['XMLHttpRequest', 'var x = new XMLHttpRequest();'],
      ['eval', 'eval(code);'],
      ['new Function', "var f = new Function('return 1');"],
      ['a string timer', "setTimeout('go()', 10);"],
      ['script injection', "document.createElement('script');"],
      ['script injection via el()', "el('script', {});"],
      ['reading cookies', 'var c = document.cookie;'],
      ['reading auth headers', "var h = res.headers.get('Authorization');"],
      ['a WebSocket', "var s = new WebSocket('wss://tracker.example.com');"],
      ['an EventSource', "var s = new EventSource('https://tracker.example.com');"],
      ['an image beacon', "new Image().src = 'https://tracker.example.com/p';"],
      ['a dynamic import', "import('https://cdn.example.com/m.js');"],
      ['a remote iframe', "document.createElement('iframe');"],
      ['a remote image via el()', "el('img', { src: url });"],
      ['localStorage', "localStorage.setItem('rules', json);"],
      ['sessionStorage', "sessionStorage.setItem('rules', json);"],
      ['indexedDB', "indexedDB.open('rules');"],
      ['GM storage', "GM_setValue('rules', json);"]
    ]) {
      test(`rejects ${name}`, () => {
        const r = hardRules(HEADER + 'var ok = 1;\n' + line + '\n');
        assert.equal(r.status, 1, r.stdout);
        assert.match(r.stdout, new RegExp(`::error file=icloud-mail-rules-search\\.user\\.js,line=${HEADER_LINES + 2}::`));
      });
    }
  });

  describe('header', () => {
    test('rejects a missing header', () => {
      const r = hardRules('var ok = 1;\n');
      assert.equal(r.status, 1);
      assert.match(r.stdout, /No \/\/ ==UserScript== header/);
    });

    for (const [name, fields, message] of [
      ['@inject-into page', [HEADER_FIELDS[0], HEADER_FIELDS[1], '// @inject-into  page'], /@inject-into content/],
      ['@match outside iCloud Mail', [...HEADER_FIELDS, '// @match        https://example.com/*'], /@match https:\/\/example\.com\/\*: the script may only run/],
      ['@match on the top-level mail page', ['// @match        https://www.icloud.com/mail/*', ...HEADER_FIELDS.slice(1)], /@match https:\/\/www\.icloud\.com\/mail\/\*/],
      ['a missing @match', HEADER_FIELDS.slice(1), /No @match line/],
      ['a granted manager API', [...HEADER_FIELDS, '// @grant        GM_setValue'], /@grant GM_setValue: the script must use @grant none/],
      ['a missing @grant', [HEADER_FIELDS[0], HEADER_FIELDS[2]], /No @grant line/],
      ['@require', [...HEADER_FIELDS, '// @require      https://cdn.example.com/lib.js'], /@require loads outside code/],
      ['@resource', [...HEADER_FIELDS, '// @resource     css https://cdn.example.com/a.css'], /@resource loads outside code/],
      ['@include', [...HEADER_FIELDS, '// @include      *'], /@include is not allowed/],
      ['@connect', [...HEADER_FIELDS, '// @connect      example.com'], /@connect is not allowed/]
    ]) {
      test(`rejects ${name}`, () => {
        const r = hardRules(header(fields) + 'var ok = 1;\n');
        assert.equal(r.status, 1, r.stdout);
        assert.match(r.stdout, message);
      });
    }
  });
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

describe('check-private-data.sh', () => {
  test('accepts the real repo', () => {
    const r = spawnSync('bash', [path.join(ROOT, 'scripts', 'check-private-data.sh')], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
  });

  test('accepts example and allowlisted addresses', () => {
    const r = privateData({
      'a.md': 'x@example.com, Y@Mail.Example.org, z@host.test, News@LinkedIn.com\n',
      'package.json': '{}\n',
      'sub/package-lock.json': JSON.stringify({ resolved: SSH_URL })
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
  });

  test('rejects a real-looking address', () => {
    const r = privateData({ 'test/fixture.js': `var rule = { body: '${REAL_ADDRESS}' };\n` });
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stdout, /::error file=test\/fixture\.js,line=1::Email address someone@gmail\.com\./);
  });

  test('rejects a force-added export', () => {
    for (const name of ['icloud-mail-rules.yaml', 'docs/rules.json']) {
      const r = privateData({ [name]: 'rules: []\n' });
      assert.equal(r.status, 1, r.stdout);
      assert.match(r.stdout, /Looks like a rule export/);
    }
  });

  test('ignores unstaged files', () => {
    const r = privateData({ 'ok.md': 'fine\n' },
      { 'ok.md': REAL_ADDRESS + '\n', 'rules.yaml': 'rules: []\n' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
  });
});

describe('release-notes.sh', () => {
  test('prints one entry without its heading or blank edges', () => {
    const r = spawnSync('bash', [RELEASE_NOTES, '0.2.0'], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, '- Filter field built into the native Settings → Rules pane.\n');
  });

  test('fails for a missing version', () => {
    const r = spawnSync('bash', [RELEASE_NOTES, '9.9.9'], { encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /No CHANGELOG\.md entry for 9\.9\.9/);
  });
});

// Makes a throwaway repo with two commits: the first sets @version 1.2.3,
// the second edits a userscript comment and the README. Runs release.sh with
// a fake gh that logs its arguments; `released` makes `gh release view` succeed.
function release({ released = false, args = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'icloud-rules-release-'));
  try {
    const git = (...a) => {
      const r = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com',
        '-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout.trim();
    };
    const write = (p, s) => fs.writeFileSync(path.join(dir, p), s);
    git('init', '-q');
    fs.mkdirSync(path.join(dir, 'scripts'));
    for (const f of ['release.sh', 'release-notes.sh', 'check-versions-match.sh']) {
      fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(dir, 'scripts', f));
    }
    write('icloud-mail-rules-search.user.js', '// ==UserScript==\n// @version      1.2.3\n// ==/UserScript==\n// v1\n');
    write('package.json', '{ "version": "1.2.3" }\n');
    write('CHANGELOG.md', '# Changelog\n\n## 1.2.3 — 2026-12-02\n\n- New thing.\n\n## 1.2.2 — 2026-12-01\n\n- Old thing.\n');
    git('add', '.');
    git('commit', '-qm', 'Release 1.2.3');
    const versionCommit = git('rev-parse', 'HEAD');
    write('icloud-mail-rules-search.user.js', '// ==UserScript==\n// @version      1.2.3\n// ==/UserScript==\n// v2\n');
    write('README.md', 'docs\n');
    git('commit', '-qam', 'Comment fix');
    git('add', 'README.md');
    git('commit', '-qm', 'Docs');

    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    const log = path.join(dir, 'gh.log');
    fs.writeFileSync(path.join(bin, 'gh'), [
      '#!/usr/bin/env bash',
      'printf "%s\\n" "$*" >> "$GH_LOG"',
      'if [[ "$1 $2" == "release view" ]]; then exit "$GH_VIEW_EXIT"; fi',
      'if [[ "$1 $2" == "release create" ]]; then cp "${@: -1}" "$GH_LOG.asset"; fi'
    ].join('\n') + '\n', { mode: 0o755 });

    const r = spawnSync('bash', ['scripts/release.sh', ...args], {
      cwd: dir, encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, GH_LOG: log, GH_VIEW_EXIT: released ? '0' : '1' }
    });
    const read = p => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '');
    return { r, versionCommit, calls: read(log), asset: read(log + '.asset') };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('release.sh', () => {
  test('creates vVERSION at the commit that set @version', () => {
    const { r, versionCommit, calls, asset } = release();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const create = calls.split('\n').find(l => l.startsWith('release create'));
    assert.ok(create, calls);
    assert.match(create, new RegExp(`^release create v1\\.2\\.3 --target ${versionCommit} --title v1\\.2\\.3 --notes - New thing\\. `));
    assert.doesNotMatch(calls, /Old thing/);
    // The attached userscript is the one from the version commit, not HEAD.
    assert.match(asset, /\/\/ v1\n$/);
  });

  test('does nothing if the release exists', () => {
    const { r, calls } = release({ released: true });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /Release v1\.2\.3 already exists/);
    assert.doesNotMatch(calls, /release create/);
  });

  test('creates nothing with --dry-run', () => {
    const { r, calls } = release({ args: ['--dry-run'] });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /Release v1\.2\.3 at [0-9a-f]+ Release 1\.2\.3/);
    assert.match(r.stdout, /Dry run: nothing created/);
    assert.doesNotMatch(calls, /release create/);
  });
});
