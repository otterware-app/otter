#!/usr/bin/env bash
# Moves `deployed` to a commit, which Cloudflare Workers Builds deploys, and waits for every server.
# The tag `servers-live` follows only once all of them run it, so a failed deploy stays to be done.
set -euo pipefail

ref=$1
servers=("otter-accounts" "otter-mail-relay" "otterware" "otter-accounting")

git fetch origin
if git rev-parse -q --verify origin/deployed >/dev/null &&
  git merge-base --is-ancestor "$ref" origin/deployed &&
  [[ "$(git rev-parse origin/deployed)" != "$ref" ]]; then
  echo "::notice::The servers already run something newer than $ref."
  exit 0
fi
# Never forced: the servers only move forward.
git push origin "$ref:refs/heads/deployed"

for _ in $(seq 100); do
  sleep "${POLL_SECONDS:-15}"
  checks=$(gh api --paginate "repos/$GITHUB_REPOSITORY/commits/$ref/check-runs?per_page=100" \
    --jq '.check_runs[] | [.name, .status, .conclusion // ""] | join("|")')
  waiting=()
  for server in "${servers[@]}"; do
    case $(grep -F "Workers Builds: $server|" <<<"$checks" || true) in
      *"|completed|success") ;;
      *"|completed|"*)
        echo "::error::$server didn't deploy. Its log is in this commit's checks. Nothing that needs it ships."
        exit 1
        ;;
      *) waiting+=("$server") ;;
    esac
  done
  if ((${#waiting[@]} == 0)); then
    git push --force origin "$ref:refs/tags/servers-live"
    echo "All four servers run $ref."
    exit 0
  fi
  echo "Waiting for ${waiting[*]}"
done
echo "::error::Still waiting for ${waiting[*]} after 25 minutes."
exit 1
