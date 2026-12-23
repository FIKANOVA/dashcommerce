#!/usr/bin/env bash
# Merge upstream main into a new branch and open a draft pull request for it.
# Run from an up-to-date main by .github/workflows/sync-upstream.yml.
#
# Env: UPSTREAM (git URL), GH_TOKEN and GITHUB_REPOSITORY (for gh),
#      GITHUB_STEP_SUMMARY (optional).
# Exits 0 when there is nothing to do, or the pull request is open.
# Exits 1 when a person has to finish it, and says how.
set -euo pipefail

say() { printf '%s\n' "$1" | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"; }

stop() {
	say "$1"
	exit 1
}

by_hand() {
	say "$1"
	say ""
	say "Finish it by hand, on an up-to-date main:"
	say ""
	say "    git switch -c $branch"
	say "    git pull --no-rebase $UPSTREAM main"
	say ""
	say "Then resolve any conflicts, push, open a pull request and merge it with a merge commit."
	exit 1
}

git config user.name "github-actions[bot]"
git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
git fetch --quiet --no-tags "$UPSTREAM" main
upstream="$(git rev-parse FETCH_HEAD)"
short="${upstream:0:7}"
branch="sync/upstream-$short"

if git merge-base --is-ancestor "$upstream" HEAD; then
	say "Already up to date with upstream ($short)."
	exit 0
fi

open="$(gh pr list --state open --base main --json headRefName,url \
	--jq '[.[] | select(.headRefName | startswith("sync/upstream-"))][0].url // ""')"
if [ -n "$open" ]; then
	say "A sync is already waiting: $open. Merge or close it, and the next run brings in the rest."
	exit 0
fi

commits="$(git log --no-merges --format='- %s' HEAD.."$upstream" | head -50)"
git switch --quiet -c "$branch"
if ! git merge --quiet --no-ff -m "chore: merge upstream main ($short)" "$upstream"; then
	files="$(git diff --name-only --diff-filter=U)"
	git merge --abort
	by_hand "Upstream $short conflicts with the fork in:

$files"
fi

# The workflow's own token may not change workflow files.
if ! git diff --quiet HEAD^1 HEAD -- .github/workflows; then
	by_hand "Upstream $short changes files in .github/workflows, which this job isn't allowed to push."
fi

git push --quiet origin "$branch" || by_hand "GitHub refused the push of $branch."

# DashCommerce patches exact EmDash versions, so a newer EmDash waits for one.
emdash="$(npm view emdash version 2>/dev/null || true)"
if [ -z "$emdash" ]; then
	note="Couldn't check for a new EmDash version."
elif [ -f "patches/emdash@$emdash.patch" ]; then
	note="The newest EmDash, $emdash, is supported."
else
	note="EmDash $emdash is out, but DashCommerce has no patch for it yet. Don't update EmDash until it does."
fi

body="Weekly merge of upstream main ($short).

**Merge with a merge commit, not a squash**, or the next sync will see these commits as new again.

$note

Upstream commits (some may be this fork's own work, merged upstream):

$commits"

url="$(gh pr create --draft --base main --head "$branch" \
	--title "chore: merge upstream main ($short)" --body "$body")" ||
	stop "Pushed $branch, but couldn't open the pull request. Check that Actions may create pull requests, then open it from the branch."
gh workflow run ci.yml --ref "$branch" ||
	stop "Opened $url, but couldn't start CI on it. Run the CI workflow on $branch."
say "Opened $url. $note"
