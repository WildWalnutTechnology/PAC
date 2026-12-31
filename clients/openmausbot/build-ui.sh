#!/usr/bin/env bash
# Builds the OpenMausBot web app for ACO from the pinned `upstream` submodule.
# Apply PAC branding to a disposable export. Keep the pinned upstream tree clean.
#   clients/openmausbot/build-ui.sh <output dir> [work dir]
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
upstream="$here/upstream"
out="${1:?output directory required}"
work="${2:-}"
if [[ -z "$work" ]]; then
  work="$(mktemp -d)" # about 2 GB with its packages
  trap 'rm -rf "$work"' EXIT
fi
test -s "$upstream/package.json" || {
  echo "Run: git submodule update --init clients/openmausbot/upstream" >&2
  exit 1
}
mkdir -p "$work" "$out"
out="$(cd "$out" && pwd)"
test -z "$(ls -A "$out")" || { echo "Output directory must be empty: $out" >&2; exit 1; }
commit="$(git -C "$upstream" rev-parse HEAD)"
test -z "$(git -C "$upstream" status --porcelain)" || {
  echo "The upstream submodule has local changes. Build from the pinned commit only." >&2
  exit 1
}
# Tracked files only. Documentation, evaluations and the separately licensed enterprise folder are
# not part of the app and stay out of the build tree.
git -C "$upstream" archive "$commit" \
  ':(exclude)docs' ':(exclude)enterprise' ':(exclude)evals' ':(exclude)third_party' . | tar -x -C "$work"
test ! -e "$work/enterprise"
node "$here/apply-paper.mjs" "$work"
cd "$work"
corepack pnpm install --ignore-scripts --frozen-lockfile --filter openmausbot
# Rollup exceeds Node's default 2 GiB heap on the macOS signing runner.
# Keep caller-supplied Node flags and limit the adjustment to the UI build.
NODE_OPTIONS="--max-old-space-size=6144 ${NODE_OPTIONS:-}" node_modules/.bin/vite build --base=./ --outDir "$out" --emptyOutDir
test -s "$out/index.html"
# A relative base is what lets ACO serve the files from its own path.
if grep -Eq '(src|href)="/assets/' "$out/index.html"; then
  echo "The build still uses root-absolute asset paths." >&2
  exit 1
fi
cp "$upstream/LICENSE" "$upstream/NOTICE" "$out/"
version="$(node -p 'require("./package.json").version')"
printf '{"name":"openmausbot","version":"%s","commit":"%s","base":"./","skin":"pac-paper"}\n' "$version" "$commit" > "$out/pac-build.json"
node "$here/check-ui.mjs" "$out"
