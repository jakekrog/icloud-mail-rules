#!/usr/bin/env bash
#
# Fails if the userscript breaks one of the hard rules in AGENTS.md: it must
# stay read-only (GET …/rules/ only), run in the content context, never use
# eval or inject scripts, and never read cookies or auth headers.
#
# This is a tripwire, not proof. It greps for the obvious ways to break a
# rule. Comment lines are skipped so the code can still say what it avoids.
#
# Usage: scripts/check-hard-rules.sh [FILE]
#   FILE defaults to the userscript. Pass - to read it from stdin (the
#   pre-commit hook does this to check the staged copy).

set -euo pipefail

USERSCRIPT="icloud-mail-rules-search.user.js"

if [[ $# -eq 0 ]]; then
  label=$USERSCRIPT
  src=$(cat -- "$(dirname "$0")/../$USERSCRIPT")
elif [[ "$1" == "-" ]]; then
  label=$USERSCRIPT
  src=$(cat)
else
  label=$1
  src=$(cat -- "$1")
fi

# Every non-comment line, prefixed with its line number ("12:code").
code=$(grep -nvE '^[[:space:]]*(//|/\*|\*)' <<< "$src" || true)

status=0

# Fails if any code line matches the extended regex $1, explaining with $2.
forbid() {
  local hits hit
  hits=$(grep -E -- "$1" <<< "$code" || true)
  [[ -z "$hits" ]] && return 0
  while IFS= read -r hit; do
    echo "::error file=$label,line=${hit%%:*}::$2"
    echo "    ${hit#*:}"
  done <<< "$hits"
  status=1
}

# Read-only: the only request is a plain fetch, which defaults to GET.
forbid 'rules/batch' \
  'rules/batch is the write endpoint. The script must stay read-only.'
forbid '[{,[:space:]]method[[:space:]]*:' \
  'Requests must use the default GET; do not pass a method.'
forbid 'XMLHttpRequest|sendBeacon|GM_xmlhttpRequest|GM\.xmlHttpRequest' \
  'Use fetch for the one GET request; other request APIs are not allowed.'

# Content context only: iCloud's CSP blocks eval and injected scripts.
forbid '\beval[[:space:]]*\(' \
  'eval is blocked by iCloud CSP and not allowed.'
forbid 'new[[:space:]]+Function\b' \
  'new Function is blocked by iCloud CSP and not allowed.'
forbid '(setTimeout|setInterval)\([[:space:]]*['\''"`]' \
  'Timers with a string body are eval; pass a function.'
forbid '(createElement|\bel)\([[:space:]]*['\''"]script' \
  'Injecting <script> elements is blocked by iCloud CSP and not allowed.'

# No cookies or auth headers.
forbid 'document\.cookie|cookieStore' \
  'The script must never read cookies.'
forbid '[Aa]uthorization|getResponseHeader|getAllResponseHeaders|\.headers\b' \
  'The script must never read auth headers or response headers.'

# The header is all comments, so check it on the full source.
if ! grep -qE '^//[[:space:]]*@inject-into[[:space:]]+content[[:space:]]*$' <<< "$src"; then
  echo "::error file=$label::The header must say // @inject-into content (never page)."
  status=1
fi

if (( status == 0 )); then
  echo "OK: $label keeps the hard rules."
fi
exit "$status"
