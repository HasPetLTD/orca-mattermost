#!/bin/sh
# Export only reviewed tracked paths, from the last commit. No local files or history.
set -eu
cd "$(git rev-parse --show-toplevel)"
git archive --format=tar.gz --prefix=mattermost-orca/ HEAD^{tree} -- \
  .github .gitignore LICENSE THIRD_PARTY_NOTICES.md README.md CONCEPT.md \
  CONTRIBUTING.md SECURITY.md PRIVACY.md CHANGELOG.md docs scripts \
  orca-plugin.json tsconfig.json panel src
