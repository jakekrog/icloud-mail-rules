#!/usr/bin/env bash
#
# Creates a GitHub release for the userscript's current @version, unless
# one already exists. CI runs this on main after every check passes, so
# bumping the version and merging is the whole release process.
#
# The release is tagged vVERSION at the commit that last changed the
# @version line, which is where that version was set, even if docs-only
# commits landed after it. Its notes are the version's CHANGELOG.md entry,
# and the userscript from that commit is attached.
#
# Userscript managers don't use releases: they update from the raw file on
# main (see @updateURL). Releases are for people reading the changelog or
# watching the repo.
#
# Usage: scripts/release.sh [--dry-run]
#   Needs full git history and an authenticated gh (in CI, GH_TOKEN with
#   contents: write). --dry-run prints the release and creates nothing.

set -euo pipefail
cd "$(dirname "$0")/.."

USERSCRIPT="icloud-mail-rules-search.user.js"

dry_run=0
case "${1:-}" in
  "") ;;
  --dry-run) dry_run=1 ;;
  *)
    echo "Usage: $0 [--dry-run]" >&2
    exit 2
    ;;
esac

scripts/check-versions-match.sh

version=$(sed -nE 's|^// @version +([^ ]+).*|\1|p' "$USERSCRIPT")
tag="v$version"

if gh release view "$tag" > /dev/null 2>&1; then
  echo "Release $tag already exists. Nothing to do."
  exit 0
fi

if [[ "$(git rev-parse --is-shallow-repository)" == "true" ]]; then
  echo "::error::Needs full git history to find where @version was set (fetch-depth: 0)."
  exit 1
fi
target=$(git log -1 --format=%H -G '^// @version' -- "$USERSCRIPT")
if [[ -z "$target" ]]; then
  echo "::error::Couldn't find the commit that set @version $version."
  exit 1
fi

notes=$(scripts/release-notes.sh "$version")

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
git show "$target:$USERSCRIPT" > "$tmp/$USERSCRIPT"

echo "Release $tag at $(git log -1 --format='%h %s' "$target")"
if (( dry_run )); then
  echo "--- notes ---"
  printf '%s\n' "$notes"
  echo "--- asset: $USERSCRIPT ($(wc -c < "$tmp/$USERSCRIPT" | tr -d ' ') bytes)"
  echo "Dry run: nothing created."
  exit 0
fi

gh release create "$tag" --target "$target" --title "$tag" --notes "$notes" "$tmp/$USERSCRIPT"
