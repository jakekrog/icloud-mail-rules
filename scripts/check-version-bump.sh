#!/usr/bin/env bash
#
# Fails if the userscript changed since BASE but its @version didn't go up.
#
# Userscript managers only install an update when @version is higher than
# the installed copy, so a change without a bump never reaches users.
#
# Usage: scripts/check-version-bump.sh BASE
#   BASE is any git ref or commit, e.g. origin/main. The current working
#   tree is compared against it, so uncommitted edits count.
#
# In CI, add the "no-version-bump" label to a PR to skip this check (for
# example, for a comment-only change).

set -euo pipefail
cd "$(dirname "$0")/.."

USERSCRIPT="icloud-mail-rules-search.user.js"

if [[ $# -ne 1 ]]; then
  echo "Usage: $0 BASE" >&2
  exit 2
fi
base=$1

# Prints the @version line's value from the userscript text on stdin.
read_version() {
  sed -nE 's|^// @version +([^ ]+).*|\1|p'
}

# Succeeds if version $1 is strictly greater than version $2.
# Both must be MAJOR.MINOR.PATCH.
version_greater() {
  local a b i
  IFS=. read -r -a a <<< "$1"
  IFS=. read -r -a b <<< "$2"
  for i in 0 1 2; do
    if (( a[i] > b[i] )); then return 0; fi
    if (( a[i] < b[i] )); then return 1; fi
  done
  return 1
}

if git diff --quiet "$base" -- "$USERSCRIPT"; then
  echo "OK: $USERSCRIPT is unchanged since $base; no bump needed."
  exit 0
fi

if ! git cat-file -e "$base:$USERSCRIPT" 2>/dev/null; then
  echo "OK: $USERSCRIPT doesn't exist at $base; nothing to compare."
  exit 0
fi

old_version=$(git show "$base:$USERSCRIPT" | read_version)
new_version=$(read_version < "$USERSCRIPT")

echo "@version at $base: ${old_version:-<missing>}"
echo "@version now:      ${new_version:-<missing>}"

semver='^[0-9]+\.[0-9]+\.[0-9]+$'
for v in "$old_version" "$new_version"; do
  if [[ ! "$v" =~ $semver ]]; then
    echo "::error file=$USERSCRIPT::Can't compare '$v'; expected MAJOR.MINOR.PATCH."
    exit 1
  fi
done

if ! version_greater "$new_version" "$old_version"; then
  echo "::error file=$USERSCRIPT::$USERSCRIPT changed but @version wasn't raised above $old_version, so installed copies won't update. Bump @version, package.json and CHANGELOG.md, or add the no-version-bump label if users don't need this change."
  exit 1
fi

echo "OK: @version went from $old_version to $new_version."
