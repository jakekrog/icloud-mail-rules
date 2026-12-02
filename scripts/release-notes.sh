#!/usr/bin/env bash
#
# Prints the CHANGELOG.md entry for VERSION, without its heading or
# surrounding blank lines. Used for GitHub release notes.
#
# Usage: scripts/release-notes.sh VERSION

set -euo pipefail
cd "$(dirname "$0")/.."

if [[ $# -ne 1 ]]; then
  echo "Usage: $0 VERSION" >&2
  exit 2
fi

# An entry runs from its "## VERSION …" heading to the next "## " heading.
# Blank lines are held back and only printed before more text, which drops
# them at the start and end.
if ! awk -v v="$1" '
  /^## / {
    if (found) exit
    split($0, word, " ")
    if (word[2] == v) found = 1
    next
  }
  !found { next }
  /^[[:space:]]*$/ { if (started) blanks++; next }
  {
    while (blanks > 0) { print ""; blanks-- }
    print
    started = 1
  }
  END { if (!started) exit 1 }
' CHANGELOG.md; then
  echo "No CHANGELOG.md entry for $1." >&2
  exit 1
fi
