# Changelog

## 0.3.1 — 2026-12-01

- YAML export: values that start with `@` (such as `@linkedin.com` or a `@Waiting` folder) are now quoted. Before, they made the whole file invalid YAML. Values a parser could read as numbers (`0x1F`, `.inf`) are quoted too.
- The filter no longer re-runs on every animation frame while Settings → Rules is open.
- Double-clicking a Copy item no longer leaves its label stuck on "Copied …".
- A slow, older rules request can no longer overwrite a newer one in the Export menu or the rules panel.
- Dragging to reorder rules is turned off while the filter has text, and the ≡ handles are dimmed. With rows hidden, a dropped rule could land somewhere other than where it appeared.
- Counts say "1 rule" instead of "1 rules".
- README: the script only works when icloud.com is in English.

## 0.3.0 — 2026-12-01

- **Export ▾** menu in the Settings → Rules header: copy or download YAML and JSON. It fetches fresh rules every time it opens.
- Removed the floating "Rules ⌕" button. The full-screen panel is still available with ⌥⇧R or from the Export menu, and it also refreshes every time it opens.
- Copying falls back to `execCommand('copy')` when the Clipboard API is refused.
- The filter now also appears if Settings → Rules is already open when the script loads.

## 0.2.0 — 2026-12-01

- Filter field built into the native Settings → Rules pane.

## 0.1.0 — 2026-12-01

- First version: a floating panel with search, a folder filter, and YAML/JSON export.
