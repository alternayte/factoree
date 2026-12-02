#!/usr/bin/env bash
# docs/specs/linear-first.md, DI-21.380. The core names a work item and an agent session only
# through AgentSessionPort and WorkItemPort (src/domain/runs/ports.ts). Each word that contains
# "linear" in any case in src/domain, src/workflows and src/activities must be in
# checks/linear-names.allow. Each word in that file must still be in the source, and the file
# gains no word against the merge base with origin/main, so the list can only shrink.
# src/adapters and src/persistence are outside the check.
set -euo pipefail
cd "$(dirname "$0")/.."
export LC_ALL=C

allow_file=checks/linear-names.allow
roots=(src/domain src/workflows src/activities)

# Allowed words of an allow file on stdin: no comments, no blank lines, sorted.
allow_words() {
  sed -e 's/#.*$//' -e 's/[[:space:]]//g' -e '/^$/d' | sort -u
}

# One "file:word" line per word and file. Tracked and untracked text files only; ignored and
# binary files do not count.
pairs=$(git grep --untracked -I -o -i -E '[A-Za-z0-9_$]*linear[A-Za-z0-9_$]*' -- "${roots[@]}" | sort -u || true)
words=$(printf '%s\n' "${pairs}" | sed -e 's/^[^:]*://' -e '/^$/d' | sort -u)
allowed=$(allow_words <"${allow_file}")

unlisted=$(comm -23 <(printf '%s\n' "${words}") <(printf '%s\n' "${allowed}") | sed '/^$/d')
stale=$(comm -13 <(printf '%s\n' "${words}") <(printf '%s\n' "${allowed}") | sed '/^$/d')

failed=0
if [ -n "${unlisted}" ]; then
  echo "checks/linear-names.sh: new Linear-named words in the core. Name the work item or agent session through AgentSessionPort or WorkItemPort, or keep the name in src/adapters." >&2
  while IFS= read -r word; do
    files=$(printf '%s\n' "${pairs}" | awk -F: -v w="${word}" '$NF == w { print $1 }' | sort -u | paste -sd ' ' -)
    echo "  ${word}: ${files}" >&2
  done <<<"${unlisted}"
  failed=1
fi
if [ -n "${stale}" ]; then
  echo "checks/linear-names.sh: words in ${allow_file} that the core no longer holds. Remove them from the file." >&2
  while IFS= read -r word; do
    echo "  ${word}" >&2
  done <<<"${stale}"
  failed=1
fi

# The list only shrinks: compare with the allow file at the merge base with origin/main. CI
# checks out with fetch-depth 0, so origin/main is there.
if ! base=$(git merge-base origin/main HEAD 2>/dev/null); then
  echo "checks/linear-names.sh: origin/main is not reachable. The check against the base allow file is skipped."
elif ! base_file=$(git show "${base}:${allow_file}" 2>/dev/null); then
  echo "checks/linear-names.sh: the merge base ${base} has no ${allow_file}. The check against the base allow file is skipped."
else
  added=$(comm -13 <(printf '%s\n' "${base_file}" | allow_words) <(printf '%s\n' "${allowed}") | sed '/^$/d')
  if [ -n "${added}" ]; then
    echo "checks/linear-names.sh: words added to ${allow_file} since the merge base with origin/main. The list can only shrink. Name the work item or agent session through AgentSessionPort or WorkItemPort." >&2
    while IFS= read -r word; do
      echo "  ${word}" >&2
    done <<<"${added}"
    failed=1
  fi
fi

if [ "${failed}" -ne 0 ]; then
  exit 1
fi
echo "checks/linear-names.sh: $(printf '%s\n' "${words}" | sed '/^$/d' | wc -l | tr -d ' ') Linear-named words in the core, all in ${allow_file}."
