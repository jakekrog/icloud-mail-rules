#!/usr/bin/env bash
#
# Fails if the userscript breaks one of the hard rules in AGENTS.md, or a
# promise in the README's "Privacy and safety" section: it must stay
# read-only (GET …/rules/ only), run only in iCloud Mail's frame and in the
# content context, never use eval or inject scripts, never read cookies or
# auth headers, never reach any other host, store nothing, and load no
# outside code.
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

# No third parties or telemetry: nothing else may reach the network.
forbid 'WebSocket|EventSource|new[[:space:]]+Image\b|\bimport[[:space:]]*\(' \
  'Only the one fetch to the rules endpoint may use the network.'
forbid '(createElement|\bel)\([[:space:]]*['\''"](iframe|img|link|object|embed|audio|video)\b' \
  'Elements that load remote content are not allowed: no third parties.'

# No storage: exports go to the clipboard or a download, nowhere else.
forbid 'localStorage|sessionStorage|indexedDB|GM_setValue|GM\.setValue' \
  'The script must not store anything in the browser.'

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

# The header is all comments, so check it separately.
header=$(sed -n '/^\/\/ ==UserScript==/,/^\/\/ ==\/UserScript==/p' <<< "$src")

# Reports a header problem.
header_error() {
  echo "::error file=$label::$1"
  status=1
}

if [[ -z "$header" ]]; then
  header_error "No // ==UserScript== header found."
fi
if ! grep -qE '^//[[:space:]]*@inject-into[[:space:]]+content[[:space:]]*$' <<< "$header"; then
  header_error "The header must say // @inject-into content (never page)."
fi

# Runs only in iCloud Mail's frame, with no manager APIs and no outside code.
MATCH_RE='^https://(www|beta)\.icloud\.com/applications/mail2/'
matches=0
grants=0
while IFS= read -r line; do
  key=$(sed -nE 's|^//[[:space:]]*@([A-Za-z-]+).*|\1|p' <<< "$line")
  value=$(sed -nE 's|^//[[:space:]]*@[A-Za-z-]+[[:space:]]*(.*[^[:space:]])?[[:space:]]*$|\1|p' <<< "$line")
  case "$key" in
    match)
      matches=$((matches + 1))
      [[ "$value" =~ $MATCH_RE ]] ||
        header_error "@match $value: the script may only run in iCloud Mail's frame (https://www.icloud.com/applications/mail2/ or beta)."
      ;;
    grant)
      grants=$((grants + 1))
      [[ "$value" == "none" ]] ||
        header_error "@grant $value: the script must use @grant none, so it gets no manager APIs (network, storage)."
      ;;
    require | resource)
      header_error "@$key loads outside code. The script must stay one self-contained file."
      ;;
    include | connect)
      header_error "@$key is not allowed. Use @match, for iCloud Mail only."
      ;;
  esac
done <<< "$header"
(( matches > 0 )) || header_error "No @match line. The script must say where it runs."
(( grants > 0 )) || header_error "No @grant line. The script must say @grant none."

if (( status == 0 )); then
  echo "OK: $label keeps the hard rules."
fi
exit "$status"
