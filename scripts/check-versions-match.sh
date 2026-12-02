#!/usr/bin/env bash
#
# Fails if the userscript's @version, package.json and the newest
# CHANGELOG.md entry don't all name the same version.
#
# Usage: scripts/check-versions-match.sh
#
# A "## Unreleased" heading at the top of CHANGELOG.md is ignored; only
# headings that start with a digit count as releases.

set -euo pipefail
cd "$(dirname "$0")/.."

USERSCRIPT="icloud-mail-rules-search.user.js"

script_version=$(sed -nE 's|^// @version +([^ ]+).*|\1|p' "$USERSCRIPT")
package_version=$(node -p "require('./package.json').version")
changelog_version=$(sed -nE 's|^## ([0-9][^ ]*).*|\1|p' CHANGELOG.md | head -n 1)

echo "userscript @version: ${script_version:-<missing>}"
echo "package.json:        ${package_version:-<missing>}"
echo "CHANGELOG.md:        ${changelog_version:-<missing>}"

if [[ -z "$script_version" ]]; then
  echo "::error file=$USERSCRIPT::No // @version line found."
  exit 1
fi

if [[ "$script_version" == "$package_version" && "$script_version" == "$changelog_version" ]]; then
  echo "OK: all three are $script_version."
  exit 0
fi

echo "::error::Versions differ. Bump @version, package.json and CHANGELOG.md together."
exit 1
