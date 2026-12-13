#!/usr/bin/env bash
set -euo pipefail

# Mirrors current HEAD of Grand567/Drabyashree-Nepse-Hub to Grand567/nepseapp (main).
# Handles:
#   1. Clearing actions/checkout extraheader so GH_MIRROR_TOKEN authenticates cleanly
#   2. Unshallowing shallow checkouts when needed for ancestor detection
#   3. Fast-forward or clean diverged merge (-X theirs + exact tree match)
#   4. Automatic fallback excluding .github/workflows/ if PAT lacks workflow scope

TARGET_REPO="${MIRROR_TARGET_REPO:-Grand567/nepseapp}"
TARGET_BRANCH="${MIRROR_TARGET_BRANCH:-main}"
TOKEN="${GH_MIRROR_TOKEN:-${GITHUB_MIRROR_TOKEN:-}}"

if [ -z "$TOKEN" ]; then
  echo "::warning::GH_MIRROR_TOKEN is not set; skipping mirror to ${TARGET_REPO}."
  exit 0
fi

# Prevent actions/checkout's repository-scoped extraheader from overriding the PAT
git config --local --unset-all http.https://github.com/.extraheader 2>/dev/null || true

if ! git config user.name >/dev/null 2>&1; then
  git config user.name "github-actions[bot]"
fi
if ! git config user.email >/dev/null 2>&1; then
  git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
fi

REMOTE_URL="${MIRROR_REMOTE_URL:-https://x-access-token:${TOKEN}@github.com/${TARGET_REPO}.git}"
if git remote get-url mirror >/dev/null 2>&1; then
  git remote set-url mirror "$REMOTE_URL"
else
  git remote add mirror "$REMOTE_URL"
fi

if [ "$(git rev-parse --is-shallow-repository 2>/dev/null || echo false)" = "true" ]; then
  echo "Shallow checkout detected; unshallowing origin before mirror check..."
  git fetch --unshallow origin || git fetch --depth=200 origin || true
fi

git fetch mirror "$TARGET_BRANCH"

TARGET_TREE=$(git rev-parse HEAD)
TARGET_SHORT=$(git rev-parse --short HEAD)
MIRROR_HEAD=$(git rev-parse "mirror/${TARGET_BRANCH}")

if git diff --quiet "$TARGET_TREE" "$MIRROR_HEAD"; then
  echo "${TARGET_REPO} (${TARGET_BRANCH}) already matches ${TARGET_SHORT}; nothing to mirror."
  exit 0
fi

PUSH_SOURCE="$TARGET_TREE"
if git merge-base --is-ancestor "$MIRROR_HEAD" "$TARGET_TREE" 2>/dev/null; then
  echo "Fast-forwarding ${TARGET_REPO} (${TARGET_BRANCH}) from ${MIRROR_HEAD:0:8} to ${TARGET_SHORT}..."
else
  echo "Histories diverged; merging ${TARGET_SHORT} into ${TARGET_REPO} (${MIRROR_HEAD:0:8}) cleanly..."
  git checkout -B mirror-sync "$MIRROR_HEAD"
  git merge -X theirs --no-edit "$TARGET_TREE" -m "chore(sync): mirror Drabyashree-Nepse-Hub (${TARGET_SHORT}) into nepseapp"
  if ! git diff --quiet HEAD "$TARGET_TREE"; then
    git read-tree --reset -u "$TARGET_TREE"
    git commit --amend --no-edit
  fi
  git diff --quiet HEAD "$TARGET_TREE"
  PUSH_SOURCE="HEAD"
fi

PUSH_LOG=$(mktemp)
trap 'rm -f "$PUSH_LOG"' EXIT

set +e
git push mirror "${PUSH_SOURCE}:refs/heads/${TARGET_BRANCH}" 2>&1 | tee "$PUSH_LOG"
PUSH_RC=${PIPESTATUS[0]}
set -e

if [ "$PUSH_RC" -eq 0 ]; then
  echo "Successfully mirrored ${TARGET_SHORT} to ${TARGET_REPO}:${TARGET_BRANCH}."
  exit 0
fi

if grep -qiE "refusing to allow .*workflow|without .*workflow.* scope" "$PUSH_LOG"; then
  echo "::notice::GH_MIRROR_TOKEN lacks workflow scope; mirroring code & data while preserving existing .github/workflows on ${TARGET_REPO}."
  git checkout -B mirror-no-wf "$MIRROR_HEAD"
  git read-tree --reset -u "$TARGET_TREE"
  git rm -rf --ignore-unmatch .github/workflows >/dev/null 2>&1 || true
  git checkout "$MIRROR_HEAD" -- .github/workflows 2>/dev/null || true
  if git diff --cached --quiet; then
    echo "Only .github/workflows differed; nothing else to mirror."
    exit 0
  fi
  git commit -m "chore(sync): mirror code & data from Drabyashree-Nepse-Hub (${TARGET_SHORT})"
  git push mirror "HEAD:refs/heads/${TARGET_BRANCH}"
  echo "Successfully mirrored non-workflow changes from ${TARGET_SHORT} to ${TARGET_REPO}:${TARGET_BRANCH}."
  exit 0
fi

echo "::error::Mirror push to ${TARGET_REPO} failed (exit ${PUSH_RC})."
exit "$PUSH_RC"
