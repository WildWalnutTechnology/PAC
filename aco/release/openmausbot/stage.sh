#!/usr/bin/env bash
# Build in an empty staging directory only. Never publish the registry package as-is.
set -euo pipefail
source_dir="$(cd "$(dirname "$0")" && pwd)"
target="${1:?output directory required}"
mkdir "$target"
cp "$source_dir"/package{,-lock}.json "$target/"
npm --prefix "$target" ci --ignore-scripts --no-fund --no-audit --omit=dev
cd "$target"
root=node_modules/openmausbot
test -s "$root/dist-server/index.js"
node "$source_dir/register-pacli.mjs" "$root/dist-server/index.js"
node "$source_dir/claude-models.mjs" "$root/dist-server/index.js"
node "$source_dir/agent-computer.mjs" "$root/dist-server/index.js"
node "$source_dir/identity.mjs" "$root/dist-server/index.js"
node "$source_dir/screen-words.mjs" "$root/dist-server/index.js"
node "$source_dir/vault.mjs" "$root/dist-server/index.js"
node "$source_dir/private-memory.mjs" "$root/dist-server/index.js"
node "$source_dir/remove-telemetry.mjs" "$root/dist-server/index.js"
node "$source_dir/install-space-turn.mjs" "$root/dist-server/index.js"
test -s "$root/LICENSE"
# The registry build ships the same separately licensed bundle at two lookup paths.
rm -rf "$root/enterprise" "$root/dist-server/enterprise" "$root/dist"
test -z "$(find "$root" -type d -name enterprise -print -quit)"
# The Claude driver uses the user's installed CLI. Exclude the SDK's optional second CLI.
rm -rf node_modules/@anthropic-ai/claude-agent-sdk-{linux,darwin,win32}-*
if [[ -f node_modules/node-linux-x64/bin/node ]]; then
  cp node_modules/node-linux-x64/bin/node ./node
  rm -rf node_modules/node-linux-x64/{bin,include,share}
fi
# The Mac verification job uses the native sandbox against this exact patched server.
if [[ "${2:-}" == --verify-space-turn ]]; then
  [[ "$(uname -s)" == Darwin ]]
  node_bin="$(node -p 'process.execPath')"
  env -i PATH="$(dirname "$node_bin")" "$node_bin" "$source_dir/check-space-turn.mjs" "$root"
  exit 0
fi
if [[ "$(uname -s)/$(uname -m)" == Linux/x86_64 ]]; then
  ./node -e 'if (parseInt(process.versions.node, 10) < 24) process.exit(1)'
  ./node --check "$root/dist-server/index.js"
  ./node "$source_dir/check-vault.mjs" "$root/dist-server"
  env -i PATH="$PWD" ./node "$source_dir/check-memory.mjs" "$root"
  env -i PATH="$PWD" ./node "$source_dir/check-claude-models.mjs" "$root"
  # Containerized build workers can disallow nested proc mounts. ACO itself
  # always requires the wrapper and never retries a refused launch outside it.
  if [[ -x /usr/bin/bwrap ]] && /usr/bin/bwrap --unshare-user --unshare-pid \
      --bind / / --dev-bind /dev /dev --proc /proc --cap-drop ALL -- /bin/true; then
    env -i PATH="$PWD" ./node "$source_dir/check-private-files.mjs" "$root"
    env -i PATH="$PWD" ./node "$source_dir/check-space-turn.mjs" "$root"
  else
    echo "File isolation not exercised on this builder (bubblewrap or namespaces unavailable)" >&2
  fi
fi
# Only the API service is launched. Do not ship npm executable links.
find node_modules -name .bin -type d -prune -exec rm -rf {} +
# The Bot app's interface: the same source at the same commit, built with a relative base so ACO
# can serve it below a session path. PAC_OPENMAUSBOT_UI takes a build made on another machine.
if [[ -n "${PAC_OPENMAUSBOT_UI:-}" ]]; then
  cp -R "$PAC_OPENMAUSBOT_UI" ui
  node "$source_dir/../../../clients/openmausbot/check-ui.mjs" ui
else
  bash "$source_dir/../../../clients/openmausbot/build-ui.sh" "$PWD/ui"
fi
test -s ui/index.html
grep -q '"version":"0.1.213"' ui/pac-build.json
grep -q '"skin":"pac-paper"' ui/pac-build.json
grep -q '7e949472abb5b3d55549423665845e325070de2a' ui/pac-build.json
printf '%s\n' 'OpenMausBot v0.1.213 (Apache-2.0)' \
  'https://github.com/milind-soni/OpenMausBot/tree/7e949472abb5b3d55549423665845e325070de2a' \
  'PAC extends the server provider registry with the workspace Pacli instance.' \
  'PAC adds the current Claude models of the ACO model manifest to the engine list.' \
  'PAC directs desktop tasks to the assigned Agent computer via PAC tools.' \
  'PAC sets the assistant identity to PAC Bot in conversations and credential prompts.' \
  'PAC adds Swedish final actions and secret fields to the saved-step checks.' \
  'PAC uses the ACO vault for shared Bot credentials and logins.' \
  'PAC keeps native notes, preferences and memory searches private to each Bot.' \
  'PAC injects verified project context into individual Space conversations.' \
  'PAC removes the upstream usage analytics and daily check-in senders.' \
  'PAC excludes the enterprise bundle and builds the browser bundle (ui/) from that source with a' \
  'relative base path, PAC icons, character artwork and styling. See node_modules/openmausbot/LICENSE and ui/NOTICE.' > NOTICE
