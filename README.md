# iCloud Mail Rules

[![CI](https://github.com/jakekrog/icloud-mail-rules/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/jakekrog/icloud-mail-rules/actions/workflows/ci.yml?query=branch%3Amain)

A userscript that makes iCloud Mail's server-side rules searchable and exportable.

At [icloud.com/mail](https://www.icloud.com/mail), iCloud Mail rules are a single long list with no search. Once you have more than a few dozen rules, finding the one you want means scrolling and squinting. This script adds:

- **A filter field** in **Settings → Rules**. Type to hide rules that don't match. It matches on rule name, address, subject text and folder, and spaces mean AND (`linkedin notif`).
- **An Export menu** next to it: copy or download all your rules as **YAML** (readable and diff-friendly, good for keeping in version control) or **JSON** (the exact data iCloud stores).
- **A full-screen rules panel** (<kbd>⌥</kbd><kbd>⇧</kbd><kbd>R</kbd>) with search, a folder filter and export.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/filter-export-dark.png">
  <img src="docs/images/filter-export-light.png" width="812" alt="iCloud Mail Settings, Rules pane. The filter contains “exam” and the count reads 8 / 205. The open Export menu offers Copy YAML, Download YAML, Copy JSON, Download JSON and Open rules panel (⌥⇧R).">
</picture>

It is **read-only**. It never creates, changes, reorders or deletes rules.

> Not affiliated with or endorsed by Apple. It relies on how icloud.com works today, so an iCloud update can break it without warning. If that happens, please [open an issue](https://github.com/jakekrog/icloud-mail-rules/issues).

## Install

You need a **userscript manager**: a browser extension that runs small scripts like this one on the sites they're written for.

### Safari (macOS)

1. Install [**Userscripts**](https://apps.apple.com/app/userscripts/id1463298887) from the Mac App Store (free) and open it once. It will ask you to choose a folder for your scripts.
2. In Safari, go to **Settings → Extensions**, enable **Userscripts**, and allow it on `icloud.com`.
3. Open the [raw script](https://raw.githubusercontent.com/jakekrog/icloud-mail-rules/main/icloud-mail-rules-search.user.js), click the Userscripts toolbar icon, and choose to install it. You can also download [`icloud-mail-rules-search.user.js`](icloud-mail-rules-search.user.js) and put it in your Userscripts folder.
4. Reload [icloud.com/mail](https://www.icloud.com/mail) and open **Settings → Rules**.

### Chrome, Edge, Firefox

1. Install [Violentmonkey](https://violentmonkey.github.io/) (open source) or [Tampermonkey](https://www.tampermonkey.net/).
   - On recent Chrome versions, you may also need to turn on **Allow User Scripts** on the extension's details page (on older versions, **Developer mode** on `chrome://extensions`).
2. Open the [raw script](https://raw.githubusercontent.com/jakekrog/icloud-mail-rules/main/icloud-mail-rules-search.user.js). The manager will offer to install it.

**Updating:** Violentmonkey and Tampermonkey check this repo for new versions automatically. With Userscripts for Safari, reinstall from the raw link (or replace the file) to update.

### Compatibility

| Browser | Manager | Status |
|---|---|---|
| Safari (macOS) | Userscripts | Tested |
| Chrome / Edge | Violentmonkey, Tampermonkey | Tested |
| Firefox | Violentmonkey, Tampermonkey | Tested (Violentmonkey needs 0.3.2 or later for export) |

**English only.** The script finds the Rules pane by its English labels, so if icloud.com is shown in another language it does nothing. iCloud in China mainland (icloud.com.cn) isn't supported either.

If you try it in a browser or manager not listed here, a quick issue saying whether it worked is very welcome.

## Usage

Open **Settings → Rules** in iCloud Mail. The header becomes:

```
Rules            207 rules  [ Filter rules      ]  [ Export ▾ ]  +
```

- **Filter:** start typing. <kbd>Esc</kbd> clears the filter, and a second <kbd>Esc</kbd> closes Settings as usual.
  **Dragging to reorder is turned off while the filter has text**, and the ≡ handles are dimmed. With rules hidden, a dropped rule could land somewhere other than where it appears, and order decides which rule wins. Clear the filter to reorder.
- **Export ▾:** each time the menu opens, it fetches a fresh copy of the rule list:
  - Copy YAML / Download YAML
  - Copy JSON / Download JSON
  - Open rules panel (<kbd>⌥</kbd><kbd>⇧</kbd><kbd>R</kbd>)

## Export formats

### YAML

One entry per rule, in iCloud's order. **Order matters**: iCloud applies only the *first* matching rule to each message.

```yaml
# iCloud Mail rules
# Exported 2026-12-02T00:23:08.731Z (207 rules)
# Rules run top to bottom; only the first matching rule applies to a message.

- name: GitHub
  from: github.com
  move: Notifications/GitHub
- from: news@linkedin.com
  move: Marketing
- name: Duolingo
  to: abc123@privaterelay.appleid.com
  move: Notifications
```

Each entry has an optional `name`, one **condition** and one **action**. Every condition is a case-insensitive "contains" match.

| Condition key | iCloud UI | Raw value |
|---|---|---|
| `from` | From | `FROM` |
| `to` | To | `TO` |
| `cc` | Cc | `CC` |
| `to_or_cc` | To or Cc | `RECP` |
| `subject` | Subject | `SUBJ` |
| `list_id` | List-Id | `LIST` |

| Action key | Value | iCloud UI | Raw value |
|---|---|---|---|
| `move` | folder path | Move to folder | `MOVE` |
| `move_and_mark_read` | folder path | Move to folder and mark as read | `MVRD` |
| `mark_read` | `true` | Mark as read | `READ` |
| `trash` | `true` | Move to Trash | `TRSH` |
| `trash_and_mark_read` | `true` | Move to Trash and mark as read | `THRD` |
| `forward` | address | Forward to | `FRWD` |
| `forward_and_mark_read` | address | Forward to and mark as read | `FDRD` |

Folder paths use `/` for nesting (`Marketing/Causes`), the same as iCloud stores them. A blank rule name and a missing rule name are both written as "no `name`". Any condition or action the script doesn't recognise is written out as raw `prefix`/`body`/`action`/`target` fields, so nothing is lost.

### JSON

The rule list exactly as iCloud returns it, sorted by `ruleSequence`. It includes `ruleId` and `ruleSequence`, and keeps quirks such as `"ruleName": ""`. Use it as a backup or for debugging.

## Privacy and safety

- **Runs only on icloud.com**, inside the Mail app's frame.
- **Read-only.** The only request it makes is the same `GET` the Mail app uses to list your rules, sent with the session you're already signed in with.
- **Reads no credentials.** It finds your account's API address from the *URLs* the Mail app requests (through the browser's Performance API). It never reads cookies, auth headers or tokens.
- **No third parties, no telemetry, no storage.** Exports go to your clipboard or your Downloads folder and nowhere else.
- One small, dependency-free file you can read in a few minutes: [`icloud-mail-rules-search.user.js`](icloud-mail-rules-search.user.js).

These claims are checked on every change. A [privacy test](test/smoke.test.js) runs the script with cookies, storage and every network API other than `fetch` blocked, and fails if anything but the one `GET` to the rules endpoint happens. [`scripts/check-hard-rules.sh`](scripts/check-hard-rules.sh) rejects code or header lines that would break them, including code the test doesn't reach.

## How it works

See [docs/API.md](docs/API.md) for notes on the private endpoints icloud.com uses for rules, including the write endpoint this script deliberately does not use.

## Development

```sh
npm install  # also turns on the git hooks in .githooks/
npm test     # runs the script in jsdom against a mocked iCloud page and API
```

The pre-commit hook blocks rule exports and real email addresses, checks the userscript against its read-only and CSP rules, and checks that the versions match. The pre-push hook runs the tests.

To try changes, edit the file in your userscript manager (or your Userscripts folder) and reload iCloud Mail.

## License

[MIT](LICENSE) © 2026 Jake Krog
