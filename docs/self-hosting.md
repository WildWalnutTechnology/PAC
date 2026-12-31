# Self-hosting ACO on Linux

[Deployment guide](../README.md#deploy) · [中文](ubuntu.md) · [App catalog](../aco/apps/README.md)

Use an x86_64 Debian 13 or Ubuntu Server 24.04 LTS host with at least 4 cores, 8 GB RAM and 20 GB of free build space. Reserve separate capacity for your work. A paired computer has shell access as the service user. Keep the SSH service restricted to trusted clients. Keep TCP ports 13773 and 3774 on loopback.

## Install Node and pnpm

Have an administrator install the build tools and arrange a dedicated account with SSH access. Use `sudo adduser pac` if a new account is needed. Verify the new login separately before closing the existing session.

```sh
sudo apt update
sudo apt install -y git ca-certificates curl xz-utils python3 build-essential libatomic1
```

Run the remaining commands **as the regular user**, in Bash. Skip the download if you already have Node.js 26.x (at least 26.5.0). This installs the Linux x64 build from the [official Node.js distribution](https://nodejs.org/dist/latest-v26.x/), checks the archive against the published SHA-256 list and adds a user-owned directory to the login path.

```bash
(
  set -eu
  test "$(id -u)" -ne 0
  test "$(uname -m)" = x86_64
  work=$(mktemp -d)
  cd "$work"
  base=https://nodejs.org/dist/latest-v26.x
  curl -fsSLO "$base/SHASUMS256.txt"
  archive=$(awk '$2 ~ /^node-v26\.[0-9]+\.[0-9]+-linux-x64\.tar\.xz$/ {print $2;exit}' SHASUMS256.txt)
  test -n "$archive"
  curl -fsSLO "$base/$archive"
  awk -v file="$archive" '$2 == file' SHASUMS256.txt | sha256sum -c -
  mkdir -p "$HOME/.local"
  tar -xJf "$archive" -C "$HOME/.local"
  ln -sfnT "$HOME/.local/${archive%.tar.xz}" "$HOME/.local/pac-node26"
  rm -- "$archive" SHASUMS256.txt
  cd "$HOME" && rmdir "$work"
) &&
export PATH="$HOME/.local/pac-node26/bin:$PATH" &&
{ grep -qxF 'export PATH="$HOME/.local/pac-node26/bin:$PATH"' "$HOME/.profile" 2>/dev/null ||
  echo 'export PATH="$HOME/.local/pac-node26/bin:$PATH"' >> "$HOME/.profile"; }
node --version
npm install -g pnpm@12.26.0
pnpm --version
```

Verify `node -v` and `pnpm -v` in a new session, then [build ACO](../README.md#build-aco-on-your-server). If necessary, run `export PATH="$HOME/.local/pac-node26/bin:$PATH"`. Keep the checkout available after building.

## Run after logout

After a successful foreground run, stop **your own** foreground copy with Ctrl+C. This example expects `~/PAC`, the default data location and a working `systemctl --user` session. It refuses to overwrite an existing unit. If you moved Node or installed agent CLIs elsewhere, update `ExecStart` and `PATH` to match. Output can contain a pairing link, so the service discards standard output. Request a link from a separate SSH session.

```bash
cd "$HOME/PAC"
(
  set -eu
  test "$(id -u)" -ne 0
  test -f aco/server/dist/bin.mjs
  node_bin=$(node -p 'process.execPath')
  unit="$HOME/.config/systemd/user/pac-community.service"
  mkdir -p "$(dirname "$unit")"
  set -C
  cat > "$unit" <<UNIT
[Unit]
Description=PAC Community
After=network.target

[Service]
Type=simple
WorkingDirectory=%h/PAC
Environment="PATH=$(dirname "$node_bin"):%h/.local/bin:/usr/local/bin:/usr/bin:/bin"
ExecStart="$node_bin" "%h/PAC/tools/start.mjs"
Restart=on-failure
RestartSec=5
StandardOutput=null
StandardError=journal
UMask=0077
NoNewPrivileges=yes

[Install]
WantedBy=default.target
UNIT
  systemctl --user daemon-reload
  systemctl --user enable --now pac-community.service
  systemctl --user is-active pac-community.service
)
loginctl enable-linger "$USER"
```

The final command keeps the user’s services active after logout. This affects all their user services and may require administrator approval. Check `systemctl --user is-active pac-community.service`. Restore the [SSH tunnel](../README.md#add-a-server-manually) locally and run `pnpm pair` on the server. Do not share full logs.

## Back up and update

Wait for ongoing tasks to finish. Stop ACO, then back up the entire data directory including session state. Keep this backup private and encrypt it before moving it off the server. Back up container volumes and model CLI settings separately. The commands below assume a clean checkout, a tracking branch, the default data directory and the user service above.

```sh
set -e
cd "$HOME/PAC"
test -z "$(git status --porcelain)"
systemctl --user stop pac-community.service
umask 077
backup=$(mktemp -d "$HOME/pac-backup.XXXXXXXX")
git rev-parse HEAD > "$backup/revision"
tar -C "$HOME" -czf "$backup/data.tar.gz" .pac-community
tar -tzf "$backup/data.tar.gz" >/dev/null
echo "$backup"
git pull --ff-only
pnpm install --frozen-lockfile
pnpm build
systemctl --user start pac-community.service
```

Build the [desktop client](../README.md#build-pac-app-on-your-computer) at the same commit. Confirm that your saved server, conversations and files still open before retiring an older backup.

For a rollback, stop the service and keep the current data intact. Check out the recorded revision in a second directory, install the locked dependencies and rebuild. Extract the matching backup into an empty directory. Set `PAC_DATA_DIR` to the restored `.pac-community` directory for both `pnpm start` and `pnpm pair`. Verify the restored copy before changing the service paths. Restore application volumes from the corresponding backups.

## Stop the service

Run `systemctl --user disable --now pac-community.service`. This leaves your data on disk. If you enabled lingering solely for this service, confirm that no other service needs it before turning it off. To revoke your current session, sign out while still connected, then remove the saved entry on the desktop.

## Optional BOT tools

Use a dedicated x86_64 Linux host with additional build space. Ask the administrator to install Bubblewrap with `sudo apt install bubblewrap` on Debian or Ubuntu. The regular ACO user needs working user namespaces. The build checks that condition before installing dependencies. If it fails, use a compatible host and keep system protections enabled.

From the checkout, run the following as the ACO user. If Corepack is missing, the commands install it under `.pac-build/` for this shell. Keep the existing pnpm installation.

```bash
cd "$HOME/PAC"
if ! command -v corepack >/dev/null; then
  npm install --prefix "$PWD/.pac-build/bot-tools" corepack &&
    export PATH="$PATH:$PWD/.pac-build/bot-tools/node_modules/.bin"
fi
corepack --version
pnpm build:bots
```

The [build script](../tools/build-bots.sh) checks the pinned submodule, stages the service and builds the interface in `.pac-build/openmausbot/`. It stops if the destination already exists. For an upgrade, stop ACO when idle and move the previous build to a backup directory first. Restart ACO, configure a model and test one conversation before enabling scheduled work. To go back, stop ACO, move the new build aside and restore the previous directory.

## BOT model access

If a bot should use a CLI account, choose a dedicated model profile outside the shared workspace. A bot can use the account’s quota. Only configure accounts you intend to use with that bot. Run both exports and sign in only to the tools you use. Run these commands as the ACO user in the SSH session where you will sign in.

```sh
export CODEX_HOME="$HOME/.local/share/pac-models/codex"
export CLAUDE_CONFIG_DIR="$HOME/.local/share/pac-models/claude"
(umask 077 && mkdir -p "$CODEX_HOME" "$CLAUDE_CONFIG_DIR")
```

Sign in from that same shell using [the CLI instructions](../README.md#your-first-agent-task). Do not copy account files into `workspace/`. Start ACO in that shell, or set the same variables in its environment. If you run the user service, use `systemctl --user edit pac-community.service` and add these lines to the override.

```ini
[Service]
Environment=CODEX_HOME=%h/.local/share/pac-models/codex
Environment=CLAUDE_CONFIG_DIR=%h/.local/share/pac-models/claude
```

Once current work finishes, restart the service with `systemctl --user restart pac-community.service`. Refresh the model status and send one short message to a bot. If it requests sign-in again, check that the account, paths and CLI executable match in both environments. For a new SSH session, export the same variables before running CLI commands. Do not share sign-in links or credential files.
