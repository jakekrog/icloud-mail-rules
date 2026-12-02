#!/usr/bin/env bash
#
# Fails if the files staged in git contain a rule export or a real email
# address.
#
# Rule exports contain real email addresses. .gitignore keeps them out, but
# `git add -f` gets around it, and addresses can also be pasted into a test
# fixture or the docs. This check is the backstop.
#
# It reads the git index, not the working tree. In the pre-commit hook that
# is exactly what's about to be committed; in CI it matches the checkout.
#
# An email address passes if its domain is reserved for examples
# (example.com, example.org, example.net, or anything under .example, .test,
# .invalid or .localhost), or if it's listed in scripts/allowed-emails.txt.
#
# Usage: scripts/check-private-data.sh

set -euo pipefail
cd "$(dirname "$0")/.."

ALLOWLIST="scripts/allowed-emails.txt"
EMAIL_RE='[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}'

status=0

# Exports: *.yaml and *.json files, except the npm package files. This
# mirrors .gitignore.
while IFS= read -r -d '' path; do
  case "${path##*/}" in
    package.json | package-lock.json) ;;
    *.yaml | *.json)
      echo "::error file=$path::Looks like a rule export. Exports contain real email addresses; unstage it with: git rm --cached '$path'"
      status=1
      ;;
  esac
done < <(git ls-files -z --cached)

# Email addresses. Lockfiles are generated, and git+ssh dependency URLs in
# them look like addresses.
rc=0
matches=$(git grep --cached -nIoE "$EMAIL_RE" -- ':(exclude,glob)**/package-lock.json') || rc=$?
if (( rc > 1 )); then
  exit "$rc"
fi

while IFS= read -r line; do
  [[ -z "$line" ]] && continue
  # git grep -no prints path:line:match.
  address=${line##*:}
  location=${line%:*}
  domain=$(tr '[:upper:]' '[:lower:]' <<< "${address#*@}")
  case "$domain" in
    example.com | example.org | example.net | *.example.com | *.example.org | *.example.net | \
      *.example | *.test | *.invalid | *.localhost)
      continue
      ;;
  esac
  if grep -qixF -- "$address" "$ALLOWLIST"; then
    continue
  fi
  echo "::error file=${location%%:*},line=${location#*:}::Email address $address. Use an example.com address, or if it's public and safe to publish, add it to $ALLOWLIST."
  status=1
done <<< "$matches"

if (( status == 0 )); then
  echo "OK: no rule exports or unlisted email addresses."
fi
exit "$status"
