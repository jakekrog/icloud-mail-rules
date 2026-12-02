# Agent and contributor notes

This repo contains a single userscript, `icloud-mail-rules-search.user.js`, that adds a filter field and an Export menu to iCloud Mail's Settings → Rules. Start with README.md for what the script does and docs/API.md for the iCloud endpoints. This file covers only what isn't obvious from those.

## Hard rules

- **The script must stay read-only.** It may only `GET …/rules/`. Never call `rules/batch` or any other write endpoint from the script. The README promises users this. Write or sync features belong in a separate tool.
- **Never write to a real iCloud account without the user approving each change.** The batch endpoint is not atomic: it returns HTTP 200 even when individual operations fail, and it accepts target folders that don't exist. See docs/API.md for the safe order of operations.
- **Run in the content context, never the page.** iCloud's Content Security Policy blocks inline and page-injected scripts, as well as `eval`. Don't switch to `@inject-into page`, add `<script>` injection, or use `eval`/`new Function`. Those approaches fail silently in real browsers.
- **Never read cookies, auth headers or tokens.** The API base is worked out from Resource Timing URLs only. Keep it that way.
- **Don't commit rule exports.** `.gitignore` excludes `*.yaml`/`*.json` (except the package files) because exports contain real email addresses. Don't loosen that rule.

## How the page is structured (what breaks when Apple ships a redesign)

- Mail runs in a same-origin iframe at `/applications/mail2/`. The script matches that frame, not `/mail/`.
- Rules header: the parent element of `[aria-label="Add New Rule"]`, containing an `<h2>Rules</h2>`.
- Rule rows: `.rule-item`, with the rule's ID in `data-rbd-draggable-id`. All rows are rendered at once (the list isn't virtualized), in `ruleSequence` order. Each row is also its own drag handle (`data-rbd-drag-handle-draggable-id`, `role="button"`): you drag from anywhere on it, and clicking it opens the rule. The ≡ at the end is only an icon, the row's last `[data-testid="symbols-glyph"]` (an earlier one is the folder icon). Class names like `ic-1qf1hdg` look generated, so don't rely on them.
- Reordering uses react-beautiful-dnd (rbd). It measures hidden rows as empty boxes, so a drop in a filtered list can land in the wrong place. While the filter has text, the script blocks drags by calling `preventDefault()` on `mousedown` and Space `keydown` inside a `.rule-item` drag handle; rbd's sensors ignore events that are already default-prevented. This only works because our listeners are on `window` in the capture phase and are added before rbd's, so keep them there. It also dims the ≡ icon and gives it a tooltip, but leaves the row's own styles alone. Touch drags aren't blocked.

## Rule semantics to respect

- Each condition is a case-insensitive "contains" match. Rules run in ascending `ruleSequence` order, and **only the first matching rule applies**.
- A missing `ruleName` and `""` mean the same thing. The YAML export drops both. The JSON export keeps the raw server data unchanged.

## Code conventions

- One file, no runtime dependencies, readable in one sitting. Users are encouraged to read it before installing.
- Plain ES5-style JavaScript (`var`, function expressions), matching the existing code. Build UI with `el()` and isolate its styles in shadow roots. The filter `<input>` is the exception: it sits in the light DOM with inline styles. Stop key events from propagating out of our controls (`isolateKeys`), so iCloud's shortcuts and the Settings modal's Esc handler don't fire while the user types.
- Copying to the clipboard must happen synchronously inside the click handler (Safari requires it). Fetch the data when the menu opens, not when an item is clicked.

## Testing and releases

- `npm test` runs the script in jsdom against a fake Rules page and a mocked API. Add a test for any behavior change.
- CI (`.github/workflows/ci.yml`) runs `npm test` on supported Node LTS versions, plus two version checks in `scripts/` that you can also run locally:
  - `scripts/check-versions-match.sh` fails if `@version`, `package.json` and the top `CHANGELOG.md` entry disagree.
  - `scripts/check-version-bump.sh origin/main` fails if the userscript changed but `@version` didn't go up. Userscript managers only update when `@version` increases. On a PR, the `no-version-bump` label skips this check (for changes users don't need, like comment fixes).
- Keep CI logic in `scripts/`, not inline in the workflow. Actions are pinned to commit SHAs; keep them pinned when updating. Dependabot (`.github/dependabot.yml`) opens weekly PRs for actions and npm dev dependencies.
- jsdom can't check CSP or real clipboard and download behavior. Manually check changes in Safari with the Userscripts app.
- Release: bump the version in `@version` (script header), `package.json` and `CHANGELOG.md`, then run `npm test`.
