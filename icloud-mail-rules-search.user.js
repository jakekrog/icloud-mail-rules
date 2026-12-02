// ==UserScript==
// @name         iCloud Mail Rules Search
// @namespace    https://github.com/jakekrog/icloud-mail-rules
// @author       Jake Krog
// @version      0.3.2
// @description  Adds a filter field and an Export menu (YAML/JSON) to iCloud Mail's Settings → Rules. Read-only.
// @match        https://www.icloud.com/applications/mail2/*
// @match        https://beta.icloud.com/applications/mail2/*
// @run-at       document-idle
// @inject-into  content
// @grant        none
// @homepageURL  https://github.com/jakekrog/icloud-mail-rules
// @supportURL   https://github.com/jakekrog/icloud-mail-rules/issues
// @updateURL    https://raw.githubusercontent.com/jakekrog/icloud-mail-rules/main/icloud-mail-rules-search.user.js
// @downloadURL  https://raw.githubusercontent.com/jakekrog/icloud-mail-rules/main/icloud-mail-rules-search.user.js
// @license      MIT
// ==/UserScript==

/*
 * How it works
 * ------------
 * iCloud Mail runs in a same-origin iframe (/applications/mail2/). This script
 * runs inside that frame and adds two controls to the Settings → Rules header:
 *
 *   - Filter: hides native rule rows that don't match. Purely DOM, no requests.
 *   - Export: fetches the rule list and copies/downloads it as YAML or JSON.
 *       GET https://pNN-mcc.icloud.com/cc/mail/v1/account/{dsid}/rules/
 *     The account URL is worked out from the app's own network traffic, and
 *     the request rides on the browser's existing session. The script never
 *     writes anything and never reads cookies or auth headers.
 *
 * A full-screen search/export panel is also available with ⌥⇧R (or from the
 * Export menu). It predates the native filter, and adds a target filter and
 * match highlighting.
 *
 * Runs in the userscript manager's isolated "content" context rather than the
 * page, because iCloud's Content Security Policy blocks page script injection.
 */
(function () {
  'use strict';
  if (window.__icmrs) return; // guard against double injection
  window.__icmrs = true;

  // ===========================================================================
  // API
  // ===========================================================================
  var api = null; // { base, qs }
  var apiWaiters = [];

  function considerUrl(raw) {
    if (api || typeof raw !== 'string') return;
    var u;
    try { u = new URL(raw, location.href); } catch (e) { return; }
    if (!/^p\d+-mcc(gateway)?\.icloud\.com$/.test(u.hostname)) return;
    var dsid = u.searchParams.get('dsid');
    var m = u.pathname.match(/\/cc\/mail\/v1\/account\/([^/]+)\//);
    if (!dsid && m) dsid = m[1];
    if (!dsid) return;
    var qs = new URLSearchParams();
    ['clientBuildNumber', 'clientMasteringNumber', 'clientId'].forEach(function (k) {
      if (u.searchParams.get(k)) qs.set(k, u.searchParams.get(k));
    });
    qs.set('dsid', dsid);
    api = {
      base: 'https://' + u.hostname.replace('-mccgateway.', '-mcc.') +
        '/cc/mail/v1/account/' + encodeURIComponent(dsid),
      qs: qs.toString()
    };
    apiWaiters.splice(0).forEach(function (fn) { fn(api); });
  }

  // Resource Timing records the full URL of every request the app makes
  // (earlier ones via the buffer, later ones via the observer). Only URLs are
  // inspected; headers and cookies are never visible here.
  try {
    performance.getEntriesByType('resource').forEach(function (e) { considerUrl(e.name); });
    new PerformanceObserver(function (list) {
      list.getEntries().forEach(function (e) { considerUrl(e.name); });
    }).observe({ type: 'resource', buffered: true });
  } catch (e) { /* PerformanceObserver unavailable; the buffer scan above still ran */ }

  function waitForApi(timeoutMs) {
    if (api) return Promise.resolve(api);
    return new Promise(function (resolve, reject) {
      function done(a) { clearTimeout(t); resolve(a); }
      var t = setTimeout(function () {
        apiWaiters.splice(apiWaiters.indexOf(done), 1);
        reject(new Error('Could not find the iCloud Mail API yet. Click a mailbox, then try again.'));
      }, timeoutMs || 15000);
      apiWaiters.push(done);
    });
  }

  // In Firefox, a content script's fetch() is sent as the extension, not the
  // page, and iCloud rejects it (HTTP 401). Firefox's content.fetch() sends it
  // as the page, like fetch() in other browsers. `content` can also be an
  // element with id="content", hence the function check.
  function pageFetch(url, init) {
    if (typeof content !== 'undefined' && content && typeof content.fetch === 'function') {
      return content.fetch(url, init);
    }
    return fetch(url, init);
  }

  function fetchRules() {
    return waitForApi().then(function (a) {
      return pageFetch(a.base + '/rules/?' + a.qs, { credentials: 'include' });
    }).then(function (r) {
      if (!r.ok) throw new Error('Rules request failed (HTTP ' + r.status + '). Try reloading iCloud Mail.');
      // Parse the text here, so the data belongs to the script even when the
      // response came from the page (Firefox).
      return r.text();
    }).then(function (text) {
      return JSON.parse(text);
    }).then(function (j) {
      if (!j || !Array.isArray(j.mailRules)) throw new Error('Unexpected response from the rules endpoint.');
      return j.mailRules.slice().sort(function (x, y) { return x.ruleSequence - y.ruleSequence; });
    });
  }

  // ===========================================================================
  // Rule vocabulary and export formats
  // ===========================================================================
  var COND = {
    FROM: { label: 'From', key: 'from' },
    TO:   { label: 'To', key: 'to' },
    CC:   { label: 'Cc', key: 'cc' },
    RECP: { label: 'To or Cc', key: 'to_or_cc' },
    SUBJ: { label: 'Subject', key: 'subject' },
    LIST: { label: 'List-Id', key: 'list_id' }
  };
  var ACTION = {
    MOVE: { label: 'Move to', key: 'move', target: true },
    MVRD: { label: 'Move & mark read', key: 'move_and_mark_read', target: true },
    READ: { label: 'Mark as read', key: 'mark_read', target: false },
    TRSH: { label: 'Move to Trash', key: 'trash', target: false },
    THRD: { label: 'Trash & mark read', key: 'trash_and_mark_read', target: false },
    FRWD: { label: 'Forward to', key: 'forward', target: true },
    FDRD: { label: 'Forward & mark read', key: 'forward_and_mark_read', target: true }
  };

  function countRules(n) { return n + (n === 1 ? ' rule' : ' rules'); }

  function condText(r) {
    return (COND[r.prefix] ? COND[r.prefix].label : r.prefix) + ' contains';
  }
  function actionText(r) {
    var a = ACTION[r.action];
    var label = a ? a.label : r.action;
    return r.target ? label + ' ' + r.target : label;
  }

  // Write a value unquoted only when no YAML parser could read it as anything
  // but that string. It must start with a letter, _ or /: "@" is reserved in
  // YAML, and a leading digit, sign or dot can read as a number (0x1F, .inf).
  function yamlScalar(s) {
    s = String(s);
    var plain = /^[A-Za-z_\/][A-Za-z0-9_.@+\/ ()&'-]*$/.test(s) &&
      !/\s$/.test(s) &&
      !/^(true|false|yes|no|on|off|y|n|null)$/i.test(s);
    return plain ? s : JSON.stringify(s); // JSON strings are valid YAML double-quoted scalars
  }

  function toYaml(rules) {
    var lines = [
      '# iCloud Mail rules',
      '# Exported ' + new Date().toISOString() + ' (' + countRules(rules.length) + ')',
      '# Rules run top to bottom; only the first matching rule applies to a message.',
      ''
    ];
    rules.forEach(function (r) {
      var first = true;
      function put(k, v) {
        lines.push((first ? '- ' : '  ') + k + ': ' + v);
        first = false;
      }
      if (r.ruleName) put('name', yamlScalar(r.ruleName));
      if (COND[r.prefix]) put(COND[r.prefix].key, yamlScalar(r.body));
      else { put('prefix', yamlScalar(r.prefix)); put('body', yamlScalar(r.body)); }
      var a = ACTION[r.action];
      if (!a) {
        put('action', yamlScalar(r.action));
        if (r.target) put('target', yamlScalar(r.target));
      } else if (a.target) {
        put(a.key, yamlScalar(r.target || ''));
      } else {
        put(a.key, 'true');
        if (r.target) put('target', yamlScalar(r.target));
      }
    });
    return lines.join('\n') + '\n';
  }

  function toJson(rules) {
    var clean = rules.map(function (r) {
      var o = {};
      Object.keys(r).forEach(function (k) { if (k.slice(0, 2) !== '__') o[k] = r[k]; });
      return o;
    });
    return JSON.stringify(clean, null, 2) + '\n';
  }

  // To add a format (e.g. CSV), add an entry here; the menu picks it up.
  var FORMATS = [
    { id: 'yaml', label: 'YAML', ext: 'yaml', mime: 'text/yaml', render: toYaml },
    { id: 'json', label: 'JSON', ext: 'json', mime: 'application/json', render: toJson }
  ];

  function filename(fmt) {
    return 'icloud-mail-rules-' + new Date().toISOString().slice(0, 10) + '.' + fmt.ext;
  }

  function download(name, text, type) {
    var blob = new Blob([text], { type: type });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  // Must be called synchronously inside a click handler (Safari requires it).
  // Tries the async Clipboard API first, then the legacy execCommand path for
  // browsers/embeds that deny clipboard permission to the page.
  function copyText(text) {
    function legacy() {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.setAttribute('style', 'position:fixed;left:-9999px;top:0');
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { /* ignore */ }
      ta.remove();
      return ok ? Promise.resolve() : Promise.reject(new Error('Copy failed'));
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).catch(legacy);
    }
    return legacy();
  }

  // ===========================================================================
  // Shared DOM helpers
  // ===========================================================================
  function el(tag, attrs, kids) {
    var e = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (k === 'text') e.textContent = attrs[k];
      else if (k === 'class') e.className = attrs[k];
      else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), attrs[k]);
      else e.setAttribute(k, attrs[k]);
    });
    (kids || []).forEach(function (c) { if (c) e.appendChild(c); });
    return e;
  }

  var THEME_VARS = [
    '.theme{--bg:#fff;--fg:#1d1d1f;--muted:#6e6e73;--line:#e5e5ea;--field:#f5f5f7;--hover:#f2f2f7;--accent:#0a84ff}',
    '@media (prefers-color-scheme:dark){.theme{--bg:#1c1c1e;--fg:#f5f5f7;--muted:#98989d;--line:#38383a;--field:#2c2c2e;--hover:#3a3a3c}}'
  ].join('\n');
  var FONT = '-apple-system,BlinkMacSystemFont,"SF Pro Text",system-ui,sans-serif';

  // ===========================================================================
  // Native controls in Settings → Rules: filter field + Export menu
  // ===========================================================================
  var native = { header: null, input: null, count: null, menu: null, query: '' };

  function findRulesHeader() {
    var add = document.querySelector('[aria-label="Add New Rule"]');
    var header = add && add.parentElement;
    var h2 = header && header.querySelector('h2');
    return h2 && h2.textContent.trim() === 'Rules' ? header : null;
  }

  function nativeRows() {
    var scope = native.header && native.header.parentElement;
    while (scope && !scope.querySelector('.rule-item')) scope = scope.parentElement;
    return scope ? Array.prototype.slice.call(scope.querySelectorAll('.rule-item')) : [];
  }

  // The whole row is the drag handle (and clicking it opens the rule), so the
  // row itself stays as it is. The ≡ glyph at the end of the row is only a
  // visual cue: dim it while dragging is blocked and say why on hover. The
  // glyph is the row's last symbols-glyph; an earlier one is the folder icon.
  function markReorderOff(row, off) {
    var glyphs = row.querySelectorAll('[data-testid="symbols-glyph"]');
    var g = glyphs[glyphs.length - 1];
    var opacity = off ? '0.3' : '';
    if (!g || g.style.opacity === opacity) return;
    g.style.opacity = opacity;
    g.style.cursor = off ? 'not-allowed' : '';
    if (off) g.setAttribute('title', 'Clear the filter to reorder');
    else g.removeAttribute('title');
  }

  function applyNativeFilter() {
    if (!native.input) return;
    var tokens = native.query.toLowerCase().split(/\s+/).filter(Boolean);
    var rows = nativeRows(), shown = 0;
    rows.forEach(function (row) {
      var text = row.textContent.toLowerCase();
      var ok = tokens.every(function (t) { return text.indexOf(t) !== -1; });
      row.style.display = ok ? '' : 'none';
      if (ok) shown++;
      markReorderOff(row, tokens.length > 0);
    });
    var label = tokens.length
      ? shown + ' / ' + rows.length + ' · clear to reorder'
      : countRules(rows.length);
    // Only write when it changes: replacing the text node is itself a DOM
    // mutation, which would wake the MutationObserver below on every frame.
    if (native.count.textContent !== label) native.count.textContent = label;
  }

  // Keep keystrokes in our controls away from iCloud's shortcuts and the
  // Settings modal's own Esc handler.
  function isolateKeys(node, onEscape) {
    ['keydown', 'keyup', 'keypress'].forEach(function (type) {
      node.addEventListener(type, function (e) {
        if (e.key === 'Escape') {
          if (type === 'keydown' && onEscape && onEscape()) { e.preventDefault(); e.stopPropagation(); }
          return; // unhandled Esc falls through so the modal can still close
        }
        e.stopPropagation();
      });
    });
  }

  function buildFilter() {
    var input = el('input', {
      type: 'search', placeholder: 'Filter rules', 'aria-label': 'Filter rules',
      style: [
        'font:13px ' + FONT, 'width:180px', 'padding:5px 9px', 'border-radius:7px',
        'border:1px solid rgba(128,128,128,.4)', 'background:rgba(128,128,128,.12)',
        'color:inherit', 'outline:none'
      ].join(';')
    });
    input.addEventListener('input', function () { native.query = input.value; applyNativeFilter(); });
    isolateKeys(input, function () {
      if (!input.value) return false;
      input.value = ''; native.query = ''; applyNativeFilter();
      return true;
    });
    native.input = input;
    native.count = el('span', { style: 'font:12px ' + FONT + ';opacity:.6;white-space:nowrap' });
  }

  var MENU_CSS = [
    THEME_VARS,
    ':host{all:initial;position:relative;display:inline-block}',
    '*{box-sizing:border-box;font-family:' + FONT + '}',
    '.trigger{font-size:13px;padding:5px 10px;border-radius:7px;cursor:pointer;color:var(--fg);',
    '  border:1px solid rgba(128,128,128,.4);background:rgba(128,128,128,.12);white-space:nowrap}',
    '.trigger:hover,.trigger[aria-expanded="true"]{border-color:var(--accent)}',
    '.menu{position:absolute;right:0;top:calc(100% + 6px);min-width:230px;z-index:2147483647;padding:5px;',
    '  background:var(--bg);color:var(--fg);border:1px solid var(--line);border-radius:10px;',
    '  box-shadow:0 10px 30px rgba(0,0,0,.35)}',
    '.menu[hidden]{display:none}',
    '.status{font-size:11px;color:var(--muted);padding:5px 9px 6px}',
    '.status.err{color:#ff453a}',
    '.item{display:flex;justify-content:space-between;gap:16px;width:100%;text-align:left;font-size:13px;',
    '  padding:6px 9px;border:0;border-radius:6px;background:none;color:var(--fg);cursor:pointer}',
    '.item:hover:not(:disabled),.item:focus-visible{background:var(--accent);color:#fff;outline:none}',
    '.item:disabled{opacity:.4;cursor:default}',
    '.hint{opacity:.6;font-size:12px}',
    '.sep{height:1px;background:var(--line);margin:5px 4px}'
  ].join('\n');

  function buildExportMenu() {
    var host = el('span');
    var root = host.attachShadow({ mode: 'open' });
    root.appendChild(el('style', { text: MENU_CSS }));

    var rules = null;   // fetched fresh each time the menu opens
    var loadId = 0;     // only the newest request may update the menu
    var items = [];
    var status = el('div', { class: 'status' });

    function item(label, hint, onPick, needsRules) {
      var b = el('button', { class: 'item', type: 'button', role: 'menuitem' }, [
        el('span', { text: label }), hint ? el('span', { class: 'hint', text: hint }) : null
      ]);
      b.addEventListener('click', function (e) {
        e.stopPropagation();
        if (needsRules && !rules) return;
        onPick(b);
      });
      b.__needsRules = needsRules;
      b.__label = label;
      items.push(b);
      return b;
    }

    var kids = [status];
    FORMATS.forEach(function (fmt) {
      kids.push(item('Copy ' + fmt.label, null, function (b) {
        copyText(fmt.render(rules)).then(function () {
          flash(b, 'Copied ' + fmt.label);
        }, function () { flash(b, 'Copy blocked — use Download'); });
      }, true));
      kids.push(item('Download ' + fmt.label, '.' + fmt.ext, function () {
        download(filename(fmt), fmt.render(rules), fmt.mime);
        hide();
      }, true));
      kids.push(el('div', { class: 'sep' }));
    });
    kids.push(item('Open rules panel', '⌥⇧R', function () { hide(); openPanel(); }, false));

    var menu = el('div', { class: 'menu theme', role: 'menu', hidden: '' }, kids);
    var trigger = el('button', {
      class: 'trigger theme', type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false',
      text: 'Export ▾', title: 'Export all rules'
    });

    function flash(b, msg) {
      var span = b.firstChild;
      clearTimeout(b.__flash);
      span.textContent = msg;
      b.__flash = setTimeout(function () { span.textContent = b.__label; hide(); }, 900);
    }
    function setLoading(state, text) {
      status.className = 'status' + (state === 'error' ? ' err' : '');
      status.textContent = text;
      items.forEach(function (b) { b.disabled = b.__needsRules && state !== 'ready'; });
    }
    function show() {
      menu.hidden = false;
      trigger.setAttribute('aria-expanded', 'true');
      rules = null;
      setLoading('loading', 'Loading rules…');
      var id = ++loadId;
      fetchRules().then(function (r) {
        if (id !== loadId) return;
        rules = r;
        setLoading('ready', 'All ' + countRules(r.length) + ', in order');
      }, function (err) { if (id === loadId) setLoading('error', err.message); });
      document.addEventListener('mousedown', outside, true);
    }
    function hide() {
      menu.hidden = true;
      trigger.setAttribute('aria-expanded', 'false');
      document.removeEventListener('mousedown', outside, true);
    }
    function outside(e) { if (!host.contains(e.target)) hide(); }

    trigger.addEventListener('click', function (e) {
      e.stopPropagation();
      menu.hidden ? show() : hide();
    });
    isolateKeys(host, function () {
      if (menu.hidden) return false;
      hide(); trigger.focus();
      return true;
    });

    root.appendChild(trigger);
    root.appendChild(menu);
    native.menu = host;
  }

  function injectNative() {
    var header = findRulesHeader();
    if (!header) { native.header = native.input = native.menu = null; native.query = ''; return; }
    if (native.header === header && header.contains(native.input)) { applyNativeFilter(); return; }

    native.header = header;
    native.query = '';
    buildFilter();
    buildExportMenu();
    var wrap = el('span', {
      style: 'display:inline-flex;align-items:center;gap:8px;margin-left:auto;margin-right:12px'
    }, [native.count, native.input, native.menu]);
    header.insertBefore(wrap, header.querySelector('[aria-label="Add New Rule"]'));
    applyNativeFilter();
  }

  // While the filter has text, block drags in the rules list. With rows hidden,
  // a dropped rule can land somewhere other than where it appears, because
  // react-beautiful-dnd measures hidden rows as empty boxes. Its mouse and
  // keyboard sensors ignore events that are already default-prevented, and
  // they listen on window in the capture phase from when the list mounts, so
  // these listeners (added at load, before any list exists) run first.
  // Clicking a rule still opens it; only the start of a drag is cancelled.
  // Touch isn't blocked: cancelling touchstart would also stop scrolling.
  function blockDragWhileFiltered(e) {
    if (!native.input || !native.query.trim()) return;
    if (e.type === 'keydown' && e.key !== ' ') return;
    var handle = e.target.closest && e.target.closest('[data-rbd-drag-handle-draggable-id]');
    if (handle && handle.closest('.rule-item')) e.preventDefault();
  }
  window.addEventListener('mousedown', blockDragWhileFiltered, true);
  window.addEventListener('keydown', blockDragWhileFiltered, true);

  var pending = false;
  new MutationObserver(function () {
    if (pending) return;
    pending = true;
    requestAnimationFrame(function () { pending = false; injectNative(); });
  }).observe(document.documentElement, { childList: true, subtree: true });
  injectNative(); // in case Settings → Rules is already open

  // ===========================================================================
  // Rules panel (⌥⇧R): the original full-screen search/export view
  // ===========================================================================
  var PANEL_CSS = [
    THEME_VARS,
    ':host{all:initial}',
    '*{box-sizing:border-box;font-family:' + FONT + '}',
    '.backdrop{position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center}',
    '.panel{width:min(1000px,94vw);height:min(760px,90vh);display:flex;flex-direction:column;border-radius:12px;overflow:hidden;',
    '  background:var(--bg);color:var(--fg);box-shadow:0 20px 60px rgba(0,0,0,.5);border:1px solid var(--line)}',
    '.head{display:flex;gap:8px;align-items:center;padding:12px;border-bottom:1px solid var(--line)}',
    '.head input,.head select{font-size:14px;padding:7px 10px;border-radius:8px;border:1px solid var(--line);background:var(--field);color:var(--fg)}',
    '.head input{flex:1;min-width:0}',
    '.head select{max-width:220px}',
    'button.b{font-size:12px;padding:7px 10px;border-radius:8px;border:1px solid var(--line);background:var(--field);color:var(--fg);cursor:pointer;white-space:nowrap}',
    'button.b:hover{border-color:var(--accent)}',
    '.status{padding:6px 12px;font-size:12px;color:var(--muted);border-bottom:1px solid var(--line);display:flex;justify-content:space-between}',
    '.list{flex:1;overflow:auto}',
    'table{width:100%;border-collapse:collapse;font-size:13px}',
    'th{position:sticky;top:0;background:var(--bg);text-align:left;font-weight:600;color:var(--muted);padding:6px 10px;border-bottom:1px solid var(--line)}',
    'td{padding:6px 10px;border-bottom:1px solid var(--line);vertical-align:top;word-break:break-word}',
    'td.n{color:var(--muted);width:44px;text-align:right}',
    'td.c{color:var(--muted);width:120px}',
    'td.v{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px}',
    'td.nm{width:170px}',
    'td.a{width:260px}',
    'tr:hover td{background:var(--hover)}',
    'mark{background:#ffd60a;color:#000;border-radius:2px}',
    '.err{color:#ff453a}'
  ].join('\n');

  var panel = { root: null, backdrop: null, loadId: 0, state: { rules: null, query: '', folder: '' } };

  function highlight(node, text, tokens) {
    text = String(text == null ? '' : text);
    if (!tokens.length) { node.textContent = text; return node; }
    var lower = text.toLowerCase(), i = 0;
    while (i < text.length) {
      var best = -1, len = 0;
      tokens.forEach(function (t) {
        var p = lower.indexOf(t, i);
        if (p !== -1 && (best === -1 || p < best)) { best = p; len = t.length; }
      });
      if (best === -1) { node.appendChild(document.createTextNode(text.slice(i))); break; }
      if (best > i) node.appendChild(document.createTextNode(text.slice(i, best)));
      node.appendChild(el('mark', { text: text.slice(best, best + len) }));
      i = best + len;
    }
    return node;
  }

  function haystack(r) {
    return [r.ruleName, r.body, r.target, condText(r), actionText(r)].join(' \u0001 ').toLowerCase();
  }

  function renderPanel() {
    var s = panel.state, ui = panel.ui;
    ui.tbody.textContent = '';
    if (!s.rules) return;
    var tokens = s.query.toLowerCase().split(/\s+/).filter(Boolean);
    var shown = 0;
    s.rules.forEach(function (r, idx) {
      if (s.folder && r.target !== s.folder) return;
      var h = r.__h || (r.__h = haystack(r));
      for (var k = 0; k < tokens.length; k++) if (h.indexOf(tokens[k]) === -1) return;
      shown++;
      ui.tbody.appendChild(el('tr', { title: 'ruleId ' + r.ruleId }, [
        el('td', { class: 'n', text: String(idx + 1) }),
        highlight(el('td', { class: 'nm' }), r.ruleName || '', tokens),
        el('td', { class: 'c', text: condText(r) }),
        highlight(el('td', { class: 'v' }), r.body, tokens),
        highlight(el('td', { class: 'a' }), actionText(r), tokens)
      ]));
    });
    ui.count.textContent = (tokens.length || s.folder)
      ? shown + ' of ' + countRules(s.rules.length)
      : countRules(s.rules.length);
  }

  function fillFolders() {
    var s = panel.state, sel = panel.ui.folder, folders = {};
    s.rules.forEach(function (r) { if (r.target) folders[r.target] = (folders[r.target] || 0) + 1; });
    sel.textContent = '';
    sel.appendChild(el('option', { value: '', text: 'All targets' }));
    Object.keys(folders).sort().forEach(function (f) {
      sel.appendChild(el('option', { value: f, text: f + ' (' + folders[f] + ')' }));
    });
    if (!folders[s.folder]) s.folder = '';
    sel.value = s.folder;
  }

  function loadPanel() {
    var ui = panel.ui;
    ui.msg.className = '';
    ui.msg.textContent = 'Loading…';
    var id = ++panel.loadId; // only the newest request may update the panel
    return fetchRules().then(function (rules) {
      if (id !== panel.loadId) return;
      panel.state.rules = rules;
      fillFolders();
      ui.msg.textContent = 'Read-only · loaded ' + new Date().toLocaleTimeString();
      renderPanel();
    }).catch(function (e) {
      if (id !== panel.loadId) return;
      ui.msg.className = 'err';
      ui.msg.textContent = e.message;
    });
  }

  function buildPanel() {
    var host = el('div', { id: 'icloud-mail-rules-panel' });
    document.body.appendChild(host);
    var root = host.attachShadow({ mode: 'open' });
    root.appendChild(el('style', { text: PANEL_CSS }));

    var s = panel.state, ui = panel.ui = {};
    ui.search = el('input', {
      type: 'search', placeholder: 'Search name, address, folder…  (space = AND)',
      oninput: function () { s.query = ui.search.value; renderPanel(); }
    });
    ui.folder = el('select', { onchange: function () { s.folder = ui.folder.value; renderPanel(); } });
    ui.count = el('span');
    ui.msg = el('span');
    ui.tbody = el('tbody');

    var btn = function (label, fn) { return el('button', { class: 'b', text: label, onclick: fn }); };
    var head = [ui.search, ui.folder, btn('Refresh', loadPanel)];
    FORMATS.forEach(function (fmt) {
      head.push(btn(fmt.label + ' ↓', function () {
        if (s.rules) download(filename(fmt), fmt.render(s.rules), fmt.mime);
      }));
    });
    head.push(btn('✕', closePanel));

    var box = el('div', { class: 'panel', role: 'dialog', 'aria-label': 'Mail rules' }, [
      el('div', { class: 'head' }, head),
      el('div', { class: 'status' }, [ui.count, ui.msg]),
      el('div', { class: 'list' }, [
        el('table', null, [
          el('thead', null, [el('tr', null, [
            el('th', { text: '#' }), el('th', { text: 'Name' }), el('th', { text: 'When' }),
            el('th', { text: 'Value' }), el('th', { text: 'Then' })
          ])]),
          ui.tbody
        ])
      ])
    ]);
    panel.backdrop = el('div', {
      class: 'backdrop theme',
      onclick: function (e) { if (e.target === panel.backdrop) closePanel(); }
    }, [box]);
    root.appendChild(panel.backdrop);
    isolateKeys(host, function () { closePanel(); return true; });
    panel.root = root;
  }

  function openPanel() {
    if (!panel.root) buildPanel();
    panel.backdrop.style.display = 'flex';
    panel.ui.search.focus();
    panel.ui.search.select();
    loadPanel(); // always fresh
  }
  function closePanel() { if (panel.backdrop) panel.backdrop.style.display = 'none'; }
  function panelOpen() { return panel.backdrop && panel.backdrop.style.display !== 'none'; }

  document.addEventListener('keydown', function (e) {
    if (e.altKey && e.shiftKey && e.code === 'KeyR') {
      e.preventDefault();
      panelOpen() ? closePanel() : openPanel();
    }
  }, true);
})();
