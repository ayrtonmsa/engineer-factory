#!/bin/bash
# Use an independent tmpfs. Allocation counters on a busy host are not attributable.
set -euo pipefail
cd "$(dirname "$0")/.."
exec bwrap --ro-bind / / --dev /dev --proc /proc --unshare-net --tmpfs /tmp \
  --setenv HOME /tmp --setenv TMPDIR /tmp --setenv FACTORY_PRIVATE_TMPFS 1 \
  node --test --test-name-pattern="recovery moves dependency bytes" tests/project-worktrees.test.mjs
