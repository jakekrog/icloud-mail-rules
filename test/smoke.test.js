// Runs the userscript in jsdom against a fake iCloud Mail page and a mocked
// rules API, then exercises the filter, Export menu and rules panel.
'use strict';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const yaml = require('js-yaml');

const SCRIPT = fs.readFileSync(
  path.join(__dirname, '..', 'icloud-mail-rules-search.user.js'), 'utf8');

// Deliberately unsorted, with a blank name and a no-target action.
const RULES = [
  { ruleId: 'b', ruleName: '', prefix: 'FROM', body: 'news@linkedin.com', action: 'MOVE', target: 'Marketing', ruleSequence: 20000 },
  { ruleId: 'a', ruleName: 'GitHub', prefix: 'FROM', body: 'github.com', action: 'MOVE', target: 'Notifications/GitHub', ruleSequence: 10000 },
  { ruleId: 'c', prefix: 'SUBJ', body: 'yes', action: 'READ', ruleSequence: 30000 },
  { ruleId: 'd', ruleName: 'Weird: #1', prefix: 'TO', body: 'x@example.com', action: 'MVRD', target: 'Fun/Stuff', ruleSequence: 40000 }
];

const tick = (ms = 0) => new Promise(r => setTimeout(r, ms));

const okResponse = (rules = RULES) =>
  ({ ok: true, status: 200, text: () => Promise.resolve(JSON.stringify({ dsId: '12345', mailRules: rules })) });

// Mirrors iCloud's markup: the whole row is the react-beautiful-dnd drag handle
// (clicking it opens the rule). The folder icon and the ≡ at the end are both
// symbols-glyph spans.
function ruleRow(r) {
  const glyph = '<span data-testid="symbols-glyph"></span>';
  return `<div class="rule-item" role="button" tabindex="0" data-rbd-draggable-id="${r.ruleId}" data-rbd-drag-handle-draggable-id="${r.ruleId}">` +
    `<div><div>${r.ruleName || ''} Move messages ${r.prefix === 'TO' ? 'to' : 'from'} ${r.body} to ${glyph} ${r.target || ''}</div>` +
    `<div>${glyph}</div></div></div>`;
}

// opts.rules replaces RULES; opts.fetch replaces the mocked rules API;
// opts.before(window) runs just before the script.
function setup(opts = {}) {
  const rules = opts.rules || RULES;
  const rows = [...rules].sort((x, y) => x.ruleSequence - y.ruleSequence).map(ruleRow).join('');
  const dom = new JSDOM(`<!doctype html><body>
    <div class="section">
      <div class="hdr"><h2>Rules</h2><ui-button aria-label="Add New Rule"></ui-button></div>
      <div class="list">${rows}</div>
    </div></body>`, {
    url: 'https://www.icloud.com/applications/mail2/current/en-us/index.html',
    runScripts: 'outside-only',
    pretendToBeVisual: true
  });
  const w = dom.window;
  const calls = { fetch: [], copied: null, downloads: [] };

  w.performance.getEntriesByType = () => [{
    name: 'https://p102-mccgateway.icloud.com:443/mailws2/v1/thread/list?clientBuildNumber=B&clientMasteringNumber=M&clientId=C&dsid=12345'
  }];
  w.PerformanceObserver = class { observe() {} };
  w.fetch = (url, init) => {
    calls.fetch.push({ url, opts: init });
    return opts.fetch ? opts.fetch(url, init) : Promise.resolve(okResponse(rules));
  };
  Object.defineProperty(w.navigator, 'clipboard', {
    value: { writeText: t => { calls.copied = t; return Promise.resolve(); } }
  });
  w.URL.createObjectURL = () => 'blob:test';
  w.URL.revokeObjectURL = () => {};
  w.HTMLAnchorElement.prototype.click = function () { calls.downloads.push(this.download); };

  if (opts.before) opts.before(w);
  w.eval(SCRIPT);
  return { dom, w, d: w.document, calls };
}

// jsdom's close() mutates the document, which wakes the script's
// MutationObserver. A frame requested then would run against the closed
// window and throw inside jsdom, so stop new frames before closing.
function teardown(dom) {
  dom.window.requestAnimationFrame = () => 0;
  dom.window.close();
}

function visibleRows(d) {
  return [...d.querySelectorAll('.rule-item')].filter(r => r.style.display !== 'none');
}

function menuOf(d) {
  const input = d.querySelector('[aria-label="Filter rules"]');
  return input.nextSibling.shadowRoot;
}

async function openMenu(d) {
  const root = menuOf(d);
  root.querySelector('.trigger').click();
  await tick(10);
  return root;
}

function menuItem(root, label) {
  return [...root.querySelectorAll('.item')].find(b => b.textContent.startsWith(label));
}

async function copyYaml(d, calls) {
  const root = await openMenu(d);
  menuItem(root, 'Copy YAML').click();
  await tick(10);
  return calls.copied;
}

// A fetch whose responses the test settles by hand, in any order.
function manualFetch() {
  const pending = [];
  const fetch = () => new Promise((resolve, reject) => pending.push({ resolve, reject }));
  return { fetch, pending };
}

describe('userscript', () => {
  describe('filter', () => {
    test('appears in the Rules header, next to the Export menu', async () => {
      const { dom, d } = setup();
      await tick(10);
      const header = d.querySelector('.hdr');
      assert.ok(header.querySelector('[aria-label="Filter rules"]'), 'filter field present');
      assert.equal(menuOf(d).querySelector('.trigger').textContent, 'Export ▾');
      // Controls sit before the + button.
      assert.equal(header.lastElementChild.getAttribute('aria-label'), 'Add New Rule');
      teardown(dom);
    });

    test('hides rows that don\'t match, ANDs words and clears on Esc', async () => {
      const { dom, w, d } = setup();
      await tick(10);
      const input = d.querySelector('[aria-label="Filter rules"]');
      const type = v => { input.value = v; input.dispatchEvent(new w.Event('input')); };

      type('github');
      assert.equal(visibleRows(d).length, 1);
      assert.match(input.previousSibling.textContent, /^1 \/ 4/);

      type('move marketing');
      assert.equal(visibleRows(d).length, 1);

      input.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      assert.equal(input.value, '');
      assert.equal(visibleRows(d).length, 4);
      teardown(dom);
    });

    test('stays idle when nothing changes and reapplies when iCloud re-renders', async () => {
      const { dom, w, d } = setup();
      await tick(50);
      let mutations = 0;
      new w.MutationObserver(m => { mutations += m.length; })
        .observe(d.documentElement, { childList: true, subtree: true });
      await tick(300); // ~18 animation frames
      assert.equal(mutations, 0, 'no DOM writes while idle');

      const input = d.querySelector('[aria-label="Filter rules"]');
      input.value = 'github';
      input.dispatchEvent(new w.Event('input'));
      d.querySelector('.list').insertAdjacentHTML('beforeend', ruleRow(
        { ruleId: 'e', ruleName: 'GitLab', prefix: 'FROM', body: 'gitlab.com', target: 'Dev' }));
      await tick(50);
      assert.equal(visibleRows(d).length, 1, 'new non-matching row is hidden');
      assert.match(input.previousSibling.textContent, /^1 \/ 5/);
      teardown(dom);
    });

    test('says "1 rule", not "1 rules"', async () => {
      const { dom, d, calls } = setup({ rules: [RULES[1]] });
      await tick(10);
      assert.equal(d.querySelector('[aria-label="Filter rules"]').previousSibling.textContent, '1 rule');
      const out = await copyYaml(d, calls);
      assert.match(out, /\(1 rule\)/);
      assert.equal(menuOf(d).querySelector('.status').textContent, 'All 1 rule, in order');
      teardown(dom);
    });

    test('blocks dragging rules while it has text', async () => {
      const { dom, w, d } = setup();
      await tick(10);
      // react-beautiful-dnd won't start a drag from an event that is default-prevented.
      const mouseDown = t => { const ev = new w.MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }); t.dispatchEvent(ev); return ev.defaultPrevented; };
      const keyDown = (t, key) => { const ev = new w.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }); t.dispatchEvent(ev); return ev.defaultPrevented; };
      const input = d.querySelector('[aria-label="Filter rules"]');
      const type = v => { input.value = v; input.dispatchEvent(new w.Event('input')); };
      const row = d.querySelector('.rule-item[data-rbd-draggable-id="a"]');
      const [folderIcon, reorderIcon] = row.querySelectorAll('[data-testid="symbols-glyph"]');
      d.body.insertAdjacentHTML('beforeend', '<div data-rbd-drag-handle-draggable-id="folder">Inbox</div>');
      const otherList = d.querySelector('[data-rbd-drag-handle-draggable-id="folder"]');

      assert.equal(mouseDown(row.firstChild), false, 'no filter: drag allowed');
      assert.equal(keyDown(row, ' '), false, 'no filter: keyboard drag allowed');
      assert.equal(reorderIcon.style.opacity, '', 'no filter: ≡ not dimmed');

      type('github');
      assert.equal(mouseDown(row.firstChild), true, 'filtered: mouse drag from anywhere in the row blocked');
      assert.equal(keyDown(row, ' '), true, 'filtered: keyboard drag blocked');
      assert.equal(keyDown(row, 'Enter'), false, 'other keys untouched');
      assert.equal(mouseDown(otherList), false, 'drag lists outside Rules untouched');
      assert.equal(reorderIcon.style.opacity, '0.3', 'filtered: ≡ dimmed');
      assert.equal(reorderIcon.getAttribute('title'), 'Clear the filter to reorder');
      assert.equal(folderIcon.style.opacity, '', 'folder icon untouched');
      assert.equal(row.style.opacity, '', 'row itself untouched');

      type('');
      assert.equal(mouseDown(row.firstChild), false, 'cleared: drag allowed again');
      assert.equal(reorderIcon.style.opacity, '', 'cleared: ≡ restored');
      assert.equal(reorderIcon.hasAttribute('title'), false);
      teardown(dom);
    });
  });

  describe('rules request', () => {
    test('GETs the rules endpoint derived from the Mail app\'s requests', async () => {
      const { dom, d, calls } = setup();
      await tick(10);
      const root = await openMenu(d);
      assert.equal(calls.fetch.length, 1);
      assert.equal(calls.fetch[0].url,
        'https://p102-mcc.icloud.com/cc/mail/v1/account/12345/rules/?clientBuildNumber=B&clientMasteringNumber=M&clientId=C&dsid=12345');
      assert.equal(calls.fetch[0].opts.credentials, 'include');
      assert.equal(calls.fetch[0].opts.method, undefined, 'GET only');
      assert.equal(root.querySelector('.status').textContent, 'All 4 rules, in order');
      teardown(dom);
    });

    test('uses content.fetch when Firefox provides it', async () => {
      // Firefox content scripts have a `content` global whose fetch() is sent as
      // the page. Define it before the script runs.
      const pageCalls = [];
      const { dom, d, calls } = setup({
        before: w => {
          w.content = { fetch: (url, init) => { pageCalls.push({ url, init }); return Promise.resolve(okResponse()); } };
        }
      });
      await tick(10);
      const root = await openMenu(d);
      assert.equal(pageCalls.length, 1);
      assert.equal(calls.fetch.length, 0, 'plain fetch unused');
      assert.equal(pageCalls[0].init.credentials, 'include');
      assert.equal(root.querySelector('.status').textContent, 'All 4 rules, in order');
      teardown(dom);
    });

    test('falls back to fetch when content is a page element', async () => {
      const { dom, d, calls } = setup({ before: w => { w.content = w.document.createElement('div'); } });
      await tick(10);
      await openMenu(d);
      assert.equal(calls.fetch.length, 1, 'fell back to plain fetch');
      teardown(dom);
    });

    test('ignores an older response that arrives after a newer one', async () => {
      const api = manualFetch();
      const { dom, w, d } = setup({ fetch: api.fetch });
      await tick(10);

      // Export menu: open (request 0), close, reopen (request 1).
      const root = menuOf(d);
      const trigger = root.querySelector('.trigger');
      trigger.click(); trigger.click(); trigger.click();
      await tick(10);
      api.pending[1].resolve(okResponse());
      await tick(10);
      api.pending[0].reject(new Error('stale failure'));
      await tick(10);
      assert.equal(root.querySelector('.status').textContent, 'All 4 rules, in order');
      assert.equal(menuItem(root, 'Copy YAML').disabled, false);

      // Rules panel: open (request 2), then Refresh (request 3).
      d.dispatchEvent(new w.KeyboardEvent('keydown', { altKey: true, shiftKey: true, code: 'KeyR', bubbles: true }));
      const panel = d.getElementById('icloud-mail-rules-panel').shadowRoot;
      [...panel.querySelectorAll('button')].find(b => b.textContent === 'Refresh').click();
      await tick(10);
      api.pending[3].resolve(okResponse());
      await tick(10);
      api.pending[2].reject(new Error('stale failure'));
      await tick(10);
      assert.match(panel.querySelector('.status').textContent, /Read-only/);
      assert.equal(panel.querySelectorAll('tbody tr').length, 4);
      teardown(dom);
    });
  });

  describe('export menu', () => {
    test('copies ordered, valid, normalized YAML', async () => {
      const { dom, d, calls } = setup();
      await tick(10);
      const root = await openMenu(d);
      menuItem(root, 'Copy YAML').click();
      await tick(10);
      const body = calls.copied.split('\n').filter(l => !l.startsWith('#')).join('\n').trim();
      assert.equal(body, [
        '- name: GitHub',
        '  from: github.com',
        '  move: Notifications/GitHub',
        '- from: news@linkedin.com',   // blank ruleName omitted
        '  move: Marketing',
        '- subject: "yes"',             // YAML boolean word is quoted
        '  mark_read: true',
        '- name: "Weird: #1"',          // special chars are quoted
        '  to: x@example.com',
        '  move_and_mark_read: Fun/Stuff'
      ].join('\n'));
      teardown(dom);
    });

    test('downloads JSON with the raw server fields, sorted', async () => {
      const { dom, d, calls } = setup();
      await tick(10);
      const root = await openMenu(d);
      let captured = null;
      const origBlob = dom.window.Blob;
      dom.window.Blob = function (parts) { captured = parts.join(''); return new origBlob(parts); };
      menuItem(root, 'Download JSON').click();
      assert.match(calls.downloads[0], /^icloud-mail-rules-\d{4}-\d{2}-\d{2}\.json$/);
      const parsed = JSON.parse(captured);
      assert.deepEqual(parsed.map(r => r.ruleId), ['a', 'b', 'c', 'd']);
      assert.equal(parsed[1].ruleName, '', 'blank names preserved in JSON');
      assert.ok(root.querySelector('.menu').hidden, 'menu closes after download');
      teardown(dom);
    });

    test('quotes YAML values a parser could misread, and round-trips', async () => {
      const values = [
        '@linkedin.com', '@Waiting',                       // "@" is reserved in YAML
        '0x1F', '0o17', '.inf', '+.inf', '.nan', '123', '1e5', '2026-12-01', '1password.com',
        'yes', 'Off', 'y', 'null',
        'a: b', 'x #y', ' lead', 'trail ', 'say "hi" \\ now', "O'Reilly", 'AT&T (US)', 'Café',
        'plain.com', 'Marketing/Causes'
      ];
      const rules = values.map((v, i) => ({
        ruleId: 'r' + i, ruleName: v, prefix: 'FROM', body: v, action: 'MOVE', target: v, ruleSequence: i
      }));
      rules.push({ ruleId: 'u', ruleName: 'Unknown', prefix: 'XHDR', body: '@x', action: 'FLAG', target: '0x1F', ruleSequence: 999 });
      const { dom, d, calls } = setup({ rules });
      await tick(10);
      const out = await copyYaml(d, calls);
      const expected = [
        ...values.map(v => ({ name: v, from: v, move: v })),
        { name: 'Unknown', prefix: 'XHDR', body: '@x', action: 'FLAG', target: '0x1F' }  // raw fallback
      ];
      // Read it back as YAML 1.2 (js-yaml's default) and as YAML 1.1 (PyYAML and
      // other older parsers), which also read words like yes/off and dates as
      // non-strings. Every value must come back as the same string in both.
      for (const [label, schema] of [['YAML 1.2', yaml.CORE_SCHEMA], ['YAML 1.1', yaml.YAML11_SCHEMA]]) {
        assert.deepEqual(yaml.load(out, { schema }), expected, label);
      }
      // Ordinary values stay unquoted so the file stays readable.
      assert.match(out, /^  from: plain\.com$/m);
      assert.match(out, /^  move: Marketing\/Causes$/m);
      teardown(dom);
    });

    test('restores a Copy item\'s label after a double-click', async () => {
      const { dom, d } = setup();
      await tick(10);
      const root = await openMenu(d);
      const item = menuItem(root, 'Copy YAML');
      item.click();
      await tick(10);
      item.click();
      await tick(10);
      assert.equal(item.firstChild.textContent, 'Copied YAML');
      await tick(1000);
      assert.equal(item.firstChild.textContent, 'Copy YAML');
      teardown(dom);
    });
  });

  describe('rules panel', () => {
    test('opens from the menu, searches and toggles with ⌥⇧R', async () => {
      const { dom, w, d, calls } = setup();
      await tick(10);
      const root = await openMenu(d);
      menuItem(root, 'Open rules panel').click();
      await tick(10);
      const panel = d.getElementById('icloud-mail-rules-panel').shadowRoot;
      assert.equal(panel.querySelectorAll('tbody tr').length, 4);

      const search = panel.querySelector('input');
      search.value = 'marketing';
      search.dispatchEvent(new w.Event('input'));
      assert.equal(panel.querySelectorAll('tbody tr').length, 1);

      d.dispatchEvent(new w.KeyboardEvent('keydown', { altKey: true, shiftKey: true, code: 'KeyR', bubbles: true }));
      assert.equal(panel.querySelector('.backdrop').style.display, 'none');
      assert.equal(calls.fetch.length, 2, 'menu and panel each fetched fresh');
      teardown(dom);
    });
  });

  describe('privacy', () => {
    // The README's "Privacy and safety" section, checked at runtime. The whole
    // flow (filter, every Export item, every panel control) runs with cookies,
    // storage and every network API except fetch trapped. Every fetch must be the
    // one GET to iCloud's rules endpoint, and nothing that loads from another
    // host may be added to the page. check-hard-rules.sh covers code this flow
    // doesn't reach.
    test('only GETs the rules endpoint, with no cookies, storage or other network use', async () => {
      const touched = [];
      const trap = (obj, name) => Object.defineProperty(obj, name, {
        configurable: true,
        get() { touched.push(name); return undefined; },
        set() { touched.push(name); }
      });
      const { dom, w, d, calls } = setup({
        before: w => {
          trap(w.document, 'cookie');
          for (const name of ['localStorage', 'sessionStorage', 'indexedDB', 'cookieStore', 'open',
            'XMLHttpRequest', 'WebSocket', 'EventSource', 'Image']) trap(w, name);
          trap(w.navigator, 'sendBeacon');
        }
      });
      await tick(10);

      const input = d.querySelector('[aria-label="Filter rules"]');
      input.value = 'git';
      input.dispatchEvent(new w.Event('input'));

      const root = menuOf(d);
      for (const label of ['Copy YAML', 'Download YAML', 'Copy JSON', 'Download JSON']) {
        if (root.querySelector('.menu').hidden) await openMenu(d);
        menuItem(root, label).click();
        await tick(10);
      }

      d.dispatchEvent(new w.KeyboardEvent('keydown', { altKey: true, shiftKey: true, code: 'KeyR', bubbles: true }));
      await tick(10);
      const panel = d.getElementById('icloud-mail-rules-panel').shadowRoot;
      const search = panel.querySelector('input');
      search.value = 'marketing';
      search.dispatchEvent(new w.Event('input'));
      const folder = panel.querySelector('select');
      folder.value = 'Marketing';
      folder.dispatchEvent(new w.Event('change'));
      const button = label => [...panel.querySelectorAll('button')].find(b => b.textContent === label);
      for (const label of ['Refresh', 'YAML ↓', 'JSON ↓', '✕']) {
        button(label).click();
        await tick(10);
      }

      assert.deepEqual(touched, [], `touched: ${touched.join(', ')}`);
      assert.equal(calls.fetch.length, 4, 'two menu opens (Download closes it), the panel and Refresh');
      for (const { url, opts } of calls.fetch) {
        assert.match(url, /^https:\/\/p102-mcc\.icloud\.com\/cc\/mail\/v1\/account\/12345\/rules\/\?/);
        assert.deepEqual(Object.keys(opts), ['credentials'], 'no method, headers or body');
      }
      assert.ok(calls.copied, 'copied to the clipboard');
      assert.equal(calls.downloads.length, 4, 'two downloads from the menu, two from the panel');

      const roots = [d, ...[...d.querySelectorAll('*')].filter(e => e.shadowRoot).map(e => e.shadowRoot)];
      for (const r of roots) {
        assert.equal(r.querySelectorAll('script, img, iframe, link, object, embed, audio, video, source').length, 0,
          'nothing that loads from another host');
      }
      teardown(dom);
    });
  });
});
