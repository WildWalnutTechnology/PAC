# PAC · Personal Agent Computer

**A cloud computer you share with your agents.** Open a project in PAC App, hand a failing test to Claude Code and close your laptop. ACO (AgentCloudOS) runs on the cloud computer. When you come back, open the same files, conversation and terminal to review the fix.

[简体中文](README.zh-CN.md) &nbsp; · &nbsp; [Features](#what-you-can-do) &nbsp; · &nbsp; [Install with an agent](#agent-prompts) &nbsp; · &nbsp; [Install by hand](#build-aco-on-your-server) &nbsp; · &nbsp; [Source guide](#engineering-guide) &nbsp; · &nbsp; [License](#commercial-use)

<p align="center">
  <img src="docs/showcase/pac-hero-en.jpg" width="720" alt="The PAC desktop with Files, Terminal and App Center on a cloud computer">
</p>

**[Get a ready-to-use PAC at pac.computer ↗](https://www.pac.computer/computers/new)** &nbsp; · &nbsp; [Compare plans](https://www.pac.computer/pricing) &nbsp; · &nbsp; [Use your own Linux server](#deploy)

With a persistent ACO service, work can continue while you’re disconnected. A request for approval, a provider limit or a server shutdown can still pause a task.

## What you can do

### Work with Claude in PAC ADE

PAC ADE puts the conversation, project tree, terminal and Git changes in one development environment. Ask **Claude Code** to reproduce a bug, inspect its commands and review the diff before you keep it. You can also use Codex and other supported agent CLIs in the same project. Sign in to each provider on the server.

<p align="center">
  <img src="docs/showcase/pac-ade-en.jpg" width="590" alt="A project and its agent conversation in PAC ADE, with a choice of model providers">
</p>

### Give a BOT a job and an inbox

**PAC BOT** lets you set up assistants with distinct roles, give them recurring tasks and bring several into a group chat. For example, one bot can collect bug reports, a second can reproduce them, and a third can draft release notes from the results.

**Agent Mail** gives an agent a dedicated email address. On an enabled computer it can search messages, read attachments and send or reply within its quota. Check `pac_mail_status` first. The self-hosted server includes the mail tools. It does not provision a mailbox. Review the recipients and attachments before authorizing a send.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/showcase/pac-bots-dark-en.webp">
    <img src="docs/showcase/pac-bots-light-en.webp" width="760" alt="Several PAC bots compare findings in a group conversation about a lost draft">
  </picture>
</p>

### Make something together in AI-native apps

For a coffee festival, start with a brief, work out the budget, design the poster and make a deck for sponsors. The agent can work on the same documents and designs you open and edit.

| App | Try it |
| --- | --- |
| [**PAC Design**](aco/apps/paper/) | Lay out a landing page with reusable components. Ask the agent to adjust the grid and check the result at different widths. |
| [**PAC Art**](aco/apps/art/) | Arrange references on a canvas, generate poster options with a configured image tool and export a favorite. |
| [**PAC Docs**](aco/apps/docs/) | Draft the festival brief, leave comments on a paragraph and recover an earlier version. |
| [**PAC Sheet**](aco/apps/sheets/) | Turn ticket sales and venue costs into formulas, charts and a pivot table. Look for **PAC Sheets** in the app list. |
| [**PAC PPT**](aco/apps/slides/) | Edit slides and speaker notes, present the deck, then save it as PPTX or export a PDF. |

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/showcase/pac-ppt-dark-en.webp">
    <img src="docs/showcase/pac-ppt-light-en.webp" width="760" alt="PAC PPT with editable slides, formatting controls and presenter notes">
  </picture>
</p>

[Browse all nine apps](aco/apps/README.md) &nbsp; · &nbsp; [See the product gallery](docs/showcase/README.md) &nbsp; · &nbsp; [Build an app](aco/app-sdk/README.md)

<details>
<summary>See the festival brief, budget, calendar and shared files</summary>

![A festival brief in PAC Docs and a mind map in PAC Board](docs/showcase/pac-plan-en.jpg)

![A financial chart in PAC Sheets and opening day in Calendar](docs/showcase/pac-data-en.jpg)

![Project materials and generated files on the server](docs/showcase/pac-drive-en.jpg)

</details>

## Deploy

**Start with at least 4 CPU cores and 8 GB of RAM on the cloud computer.** Use a dedicated x86_64 Linux host with at least 20 GB free for the build, plus room for projects, containers and backups. Allow extra memory for large projects, image builds or several bots.

| Where | What to prepare | What runs there |
| --- | --- | --- |
| Cloud computer | Debian 13 or Ubuntu Server 24.04 LTS, SSH access as a regular user, Git, Node.js 26.x (≥26.5.0), pnpm 12.26.0 | ACO, workspace files, model CLIs and optional apps |
| Local computer | macOS, Windows or Linux with a graphical desktop, Git, Node.js 26.x (≥26.5.0), npm and an SSH client | PAC App and an SSH tunnel to ACO |

**Want to start with a project instead of a server build?** [Choose a PAC cloud computer](https://www.pac.computer/computers/new) and skip the self-hosting instructions. If you have your own Linux machine, the SSH setup below needs no PAC account. Both machines need access to GitHub and package downloads. Docker is optional.

[Agent install](#agent-prompts) · [Cloud](#build-aco-on-your-server) · [Local](#build-pac-app-on-your-computer) · [Pair](#add-a-server-manually) · [First task](#your-first-agent-task) · [Troubleshooting](#troubleshooting)

> **Access and costs.** A paired device can run commands and access files with the server user’s permissions. Run ACO as a regular user. Keep ports 13773 and 3774 off the public internet. You pay for your host, network and model usage. You can verify the connection and file operations without a model account.

> **Product analytics are on by default.** PAC receives a random ID, feature events, results and versions through PostHog in the US. Events exclude chats, file contents and secrets. Opt out in the first notice or in Settings → Data & privacy → Usage data. To disable reporting before the first connection, build the server with `VITE_PAC_POSTHOG_TOKEN='' pnpm build`. [Fields, network metadata and opt-out](shared/pac-analytics/README.md)

### Agent prompts

#### A · Install both sides from your computer

Paste the block below into a **local coding agent with terminal and SSH access**. Fill in the first three lines. A saved SSH alias such as `pac-box` is easiest. Otherwise supply `user@host`, the SSH port, a verified host fingerprint and, if needed, the **path** to your key. Never paste its contents.

| What you have | What to do before the agent starts |
| --- | --- |
| SSH key or password | Verify the fingerprint with your host. Connect once yourself. Load your key into your local SSH agent, or enter the password in the SSH terminal when prompted. |
| Only a root login | Use it privately to install prerequisites and create a dedicated account, for example `adduser pac` on Debian or Ubuntu. Set up that user’s SSH access and test it in a second session. Run PAC as the regular user. |
| A sudo prompt, model sign-in or pairing link | Complete it yourself in the terminal, provider’s sign-in flow or PAC App. Keep root and sudo passwords, key passphrases, tokens and one-time links out of agent chats, scripts and logs. |

```text
SSH destination: pac@server.example.com (or my configured alias)
SSH port: 22 (use my SSH config if I supplied an alias)
Authentication: local SSH agent. Host fingerprint: <verified SHA256 fingerprint>.
Install PAC from https://github.com/WildWalnutTechnology/PAC using its current README.
Use a separate ~/PAC checkout on each machine. Report which commands run locally and remotely.
Check that the host key matches. Stop on mismatch. Never disable host checking.
Do not request or print passwords, private keys, login codes, pairing URLs or session data.
I will handle password and sudo prompts in a private terminal. If needed, give me the command.
Do not change SSH, firewall or account settings, overwrite files, stop other services or buy anything.
Check existing directories, ports and services first. Preserve all local edits.
On the cloud host check Linux x86_64, 4+ cores, 8+ GB RAM, 20+ GB free and a non-root user.
Check the README system packages, Git, Node 26.x (>=26.5.0), npm and pnpm 12.26.0.
Clone main, record its full commit and use that exact revision on both machines.
In the cloud checkout run pnpm install --frozen-lockfile and pnpm build.
Keep pnpm start running privately with stdout suppressed. Verify loopback-only listeners
and HTTP 200 at http://127.0.0.1:13773/. Do not enable persistent services without approval.
On my computer check Git, Node 26.x, npm, SSH and a graphical session.
In clients/desktop run npm ci, npm run build and npm start. Verify the Add server window.
Keep an SSH tunnel open locally, substituting my destination and port as needed:
ssh -NT -o ExitOnForwardFailure=yes -L 127.0.0.1:13773:127.0.0.1:13773 pac@server.example.com
Verify HTTP 200 locally. Have me run pnpm pair in a separate SSH terminal in ~/PAC,
then paste the link directly into PAC App. Do not capture or relay the link.
Guide me to create Documents/pac-check in Files, reconnect and verify the folder.
Do not install optional apps, send mail or call paid models. Report both commits,
versions, build outcomes, app path, how to reconnect and stop, and any unverified steps.
```

**Installing just one side?** [Cloud only, desktop only and connection diagnostics](#more-agent-prompts) are also available. To follow the installation yourself, start below.

### Build ACO on your server

**1. Open terminal A on your computer and sign in to the server.** Replace `pac@server.example.com` everywhere with your own SSH user and host. Verify the host fingerprint using an independent source from your provider before accepting it. For a custom SSH port such as 2222, put `-p 2222` immediately after `ssh` in each command.

```sh
ssh pac@server.example.com
```

Terminal A now runs commands **on the server**. Check the user, OS, architecture, CPU count, memory and space on the disk that holds your home directory.

```sh
whoami
cat /etc/os-release
uname -m
nproc
free -h
df -h "$HOME"
```

**2. Prepare the server tools.** On Debian 13 or Ubuntu 24.04, have an administrator install the system packages below. If your user has no sudo access, the administrator only needs to handle this step. Keep your existing SSH configuration.

```sh
sudo apt update
sudo apt install -y git ca-certificates curl xz-utils python3 build-essential libatomic1
```

Switch back to the regular user who will run ACO. If Node is missing or outside the supported range, install [Node.js 26.x](https://nodejs.org/en/download) in your user account. The [Linux x64 commands](docs/self-hosting.md#install-node-and-pnpm) include a checksum check and pnpm installation. If you already have pnpm 12.26.0, skip the install line.

```sh
node --version
npm --version
npm install -g pnpm@12.26.0
pnpm --version
```

Expect `v26.5.0` or a later 26.x release and `12.26.0`. If npm reports a permission error, use a user-owned Node installation.

**3. Build and start ACO in terminal A.** Start with an unused `~/PAC` path. If it already exists, check the remote and local edits before following the [update guide](docs/self-hosting.md). Continue only when each command succeeds. On an 8 GB machine, avoid other large builds at the same time.

```sh
cd "$HOME"
git clone https://github.com/WildWalnutTechnology/PAC.git
cd PAC
git rev-parse HEAD
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

**Leave terminal A open** after `Pairing URL` appears. Stopping this foreground process stops the server. You will generate a fresh link when the app is ready. To keep ACO running after logout, verify the first connection, then switch to the [systemd user service](docs/self-hosting.md#run-after-logout). Stop the foreground process before starting the service.

### Build PAC App on your computer

**4. Open terminal B on your computer.** Stay on your local desktop. Use Terminal on macOS, PowerShell on Windows or a terminal in your Linux desktop session. Install [Git](https://git-scm.com/downloads), [Node.js 26.x](https://nodejs.org/en/download) and an SSH client, reopen the terminal and check the tools.

```sh
git --version
node --version
npm --version
ssh -V
```

**5. Clone and package the app in terminal B.** Only the `clients/desktop` directory needs dependencies here. Compare the commit printed by `git rev-parse` with terminal A. Use the same revision on both machines for the first deployment. If PowerShell blocks `npm.ps1`, use `npm.cmd` in place of `npm`.

```sh
cd "$HOME"
git clone https://github.com/WildWalnutTechnology/PAC.git
cd PAC/clients/desktop
git rev-parse HEAD
npm ci
npm run build
npm start
```

The first build downloads Electron. When **Add server** appears, leave terminal B open. Next time, open PAC Community from `PAC/clients/desktop/dist/`. Keep the whole output folder together. [Desktop client guide](clients/desktop/README.md)

| Local OS | Example path inside `dist/` |
| --- | --- |
| macOS on Apple silicon | `PAC Community-darwin-arm64/PAC Community.app` |
| Linux x86_64 | `PAC Community-linux-x64/PAC Community` |
| Windows x64 | `PAC Community-win32-x64/PAC Community.exe` |

Running both components on one Linux desktop? Reuse the existing checkout and run the three npm commands from `~/PAC/clients/desktop`. Skip the tunnel and second SSH login. Run the pairing commands in step 7 in a separate terminal on that machine.

### Add a server manually

**6. On your computer, open terminal C for the SSH tunnel.** This forwards local port 13773 to port 13773 on the server. Keep it running. A quiet terminal is normal. Ctrl+C closes the tunnel.

```sh
ssh -NT -o ExitOnForwardFailure=yes -L 127.0.0.1:13773:127.0.0.1:13773 pac@server.example.com
```

**7. On your computer, open terminal D to check the tunnel and then sign in.** Leave A, B and C running and run this check in the new local terminal.

```sh
node -e "fetch('http://127.0.0.1:13773/').then(r => console.log('HTTP', r.status))"
```

Once you see `HTTP 200`, sign in from terminal D using the same server user as terminal A.

```sh
ssh pac@server.example.com
```

Terminal D is now **on the server**. If you set `PAC_DATA_DIR` when starting ACO, set it to the same value in this session.

```sh
cd "$HOME/PAC"
pnpm pair
```

**8. Finish pairing in PAC App on your computer.**

1. Choose **Add server** and give it a name such as “My Debian server”.
2. Copy the entire URL after `Pair URL` in terminal D, including the value after `#token=`. It starts with `http://127.0.0.1:13773/pair#token=`. Keep `127.0.0.1` because it points to your local SSH tunnel.
3. Within five minutes, paste it into **One-time pairing link** and click **Connect and save**. Each link works once. **Keep it out of agent chats, support tickets and screenshots.**
4. In **Files → Documents**, create a folder called `pac-check`. Choose **Servers**, reopen the saved server and check the folder is still there. To verify the default workspace on the server, run this command in terminal D. Once you see `PAC OK`, you can close D.

```sh
test -d "$HOME/.pac-community/workspace/Documents/pac-check" && echo "PAC OK"
```

**Next time**, make sure ACO is running, restore the tunnel from terminal C and select the saved server in PAC App. If your session expires, generate a new link and choose **Pair again**. Removing a server clears its connection and session on this device. Files stay on the server.

<details>
<summary>What pairing looks like</summary>

![The local PAC App invites you to name the server and paste a one-time link](docs/showcase/pac-connect-en.jpg)

</details>

<details>
<summary><strong>Add a second server or use a browser</strong></summary>

Use a separate local port for each server. For instance, forward local port 23773 to the second server’s port 13773.

```sh
ssh -NT -o ExitOnForwardFailure=yes -L 127.0.0.1:23773:127.0.0.1:13773 user@second-server
```

Run `PAC_LOCAL_PORT=23773 pnpm pair` from the PAC directory on the second server and choose **Add server**. Removing an entry clears its local connection and session. Remote files and running jobs stay in place.

To use a browser, open a fresh full pairing URL on your computer. The app and browser each need their own link.

</details>

### Your first agent task

The folder test above is enough to check the deployment. To use a model, open **Settings → Models & Agents → Agents** in your connected workspace.

1. Choose Codex or Claude Code. If it shows **Not installed**, expand **Install** and confirm which tool to install. If the tool is disabled or missing, choose **Enable** or **Add an Agent**.
2. In an SSH terminal **on the server**, sign in as the same user who runs ACO. Pick one of the options below. If the CLI is already signed in, refresh its status. If a newly installed command is missing, run `export PATH="$HOME/.local/bin:$PATH"` first.

**Using a CLI with PAC BOT?** Before signing in, [choose a private model configuration directory](docs/self-hosting.md#bot-model-access) and set the same path for the CLI and ACO. A login in your SSH shell alone may leave the bot disconnected.

**For Codex**, complete device authorization in your local browser.

```sh
codex --version
codex login --device-auth
```

**For Claude Code**, follow the terminal instructions to authorize in your browser.

```sh
claude --version
claude auth login
```

Use login codes only in the provider’s own flow. Return to PAC, refresh the status and check the agent is available. Open **Explore → New chat**, then **Choose model** below the input. Pick a model from the agent you just configured. Calls may use your subscription allowance or incur API charges.

**Try this first prompt** to verify the agent can write and read a file. Review any permission request. Open `pac-hello.md` in **Project files** in the same conversation to confirm the result. New chats have their own working directories, so the file may be outside **Documents**.

```text
Create pac-hello.md in the current working directory only. If it exists, stop.
Write one line containing PAC-OK, then read it back and report the absolute path and first line.
Do not change other files, install software, use the network or commit anything.
If you lack write permission, tell me and stop.
```

## Engineering guide

### What the installer builds

1. **Cloud computer.** `pnpm install --frozen-lockfile` resolves the workspace in [pnpm-workspace.yaml](pnpm-workspace.yaml) using the checked-in [lockfile](pnpm-lock.yaml). Keep Python 3, Make and a C/C++ toolchain available for native dependencies such as the terminal bridge. [tools/build.mjs](tools/build.mjs) builds [the renderer](clients/web/) with the self-hosted profile, bundles [the ACO server](aco/server/) and copies the interface into `aco/server/dist/client`. Keep the checkout and installed dependencies with the build.
2. **Startup and pairing.** [tools/start.mjs](tools/start.mjs) launches `aco/server/dist/bin.mjs` as your regular user. It binds to `127.0.0.1:13773`. The SSH tunnel carries HTTP and WebSocket traffic. The local device channel uses `3774`. `pnpm pair` reads the same state and issues a single-use, five-minute link. No relay setup or inbound web port is needed.
3. **Local computer.** [clients/desktop](clients/desktop/) is the Electron launcher for SSH connections. `npm ci` uses its own lockfile. `npm run build` packages the client for your current OS and CPU. The [native PAC App build guide](clients/native/README.md) and [shared client packages](clients/packages/) are also included for developers. `pnpm build:native` builds the host and preloads from the workspace root. This separate target does not package the SSH launcher or sign an installer.
4. **Inside ACO.** [aco/runtime](aco/runtime/) implements files, agents, bots, mail and app management. [aco/skills](aco/skills/) and the [CLI](aco/runtime/src/toolkit/cli/) supply agent tools. [shared/pac-node](shared/pac-node/) contains the Go device service. Its own `go.mod` declares the Go version. For image builders, [aco/image](aco/image/) and [aco/release](aco/release/) contain system installation and update tooling. `python3 aco/image/self-host/build.py ./aco-host` builds the operator tool at a new path. Machine provisioning and signed updates are separate from this user-level install.

### Optional capabilities

| Capability | Setup and check |
| --- | --- |
| Claude Code and Codex | Install and sign in as the ACO user. Verify the CLI in an SSH session and make sure the service uses the same `PATH`. [Try a file task](#your-first-agent-task). |
| PAC BOT | On an x86_64 Linux server with Bash, Git, npm, Corepack and Bubblewrap at `/usr/bin/bwrap`, run `pnpm build:bots` from the root. The script checks user namespaces, fetches the pinned OpenMausBot submodule and stages its UI and API in `.pac-build/openmausbot/`. [Prepare the BOT tools](docs/self-hosting.md#optional-bot-tools) and allow extra RAM and disk. Restart ACO when idle, configure a supported provider and try one bot before adding a schedule. |
| AI-native apps | Install Docker Engine and Buildx on an isolated host. Check `docker info` and `docker buildx version` as the ACO user. Use App Center to build local images on demand. Image generation requires a compatible tool and its credentials. [App dependencies and builds](aco/apps/README.md). |
| Agent Mail | The [mail integration](aco/runtime/src/mail/) requires an enabled mailbox. An unconnected self-hosted computer will report that mail is not configured. |

### Keep work running and recover it

After the first connection, move from the foreground process to a [systemd user service](docs/self-hosting.md#run-after-logout). Stop your foreground copy first. Restore the SSH tunnel every time you reconnect.

- **Storage.** The default `~/.pac-community/` holds `workspace/` for files, `state/` for server data and `system/` for agent state. If you specify `PAC_DATA_DIR`, use the same absolute path when starting and pairing.
- **Updates.** Let jobs finish, stop ACO and record `git rev-parse HEAD`. Back up the whole data directory, app volumes and CLI configuration separately. Update a clean checkout with `git pull --ff-only`, rebuild both sides at the same revision and verify your saved server and files. [Backup and recovery](docs/self-hosting.md#back-up-and-update).
- **Check a fresh build.** As a regular user on an idle Linux test host, run `pnpm test`, `pnpm build` and `pnpm test:smoke` from the root. Start the smoke check before `pnpm start`. It needs port 3774 free and uses a temporary profile and a loopback port. It checks the renderer, pairing and link expiry after first use, the app catalog, file persistence across a restart and sign-out. Check the SSH tunnel and the desktop window separately.

### More agent prompts

<details>
<summary><strong>B · Give this to the agent on the cloud server</strong></summary>

```text
Deploy ACO on this Linux server only. Do not build the desktop client here.
Follow the README at https://github.com/WildWalnutTechnology/PAC.
Check the architecture, CPU count, memory, free disk space, SSH, user, Git and build tools.
Use a dedicated non-root user, Node.js 26.x (26.5.0 or later) and pnpm 12.26.0.
List any missing system prerequisites for the administrator. Do not change SSH or firewall settings.
For a new install, clone https://github.com/WildWalnutTechnology/PAC.git to ~/PAC.
If the path exists, inspect its origin and changes first. Do not overwrite files or stop existing services.
Run pnpm install --frozen-lockfile and pnpm build at the repository root.
Keep pnpm start running. Suppress pairing data and keep startup logs out of chat.
Verify HTTP 200 at http://127.0.0.1:13773/ and loopback-only listeners on 13773 and 3774.
Report versions, the commit, how ACO is running and how to stop it. Tell me how to run pnpm pair myself.
Do not request secrets, purchase services, install optional apps or make paid model calls.
```

</details>

<details>
<summary><strong>C · Give this to the agent on your computer</strong></summary>

```text
Build PAC App on this desktop only. My ACO server is already running at SSH destination pac@server.example.com.
Check Git, Node.js 26.x (26.5.0 or later), npm and the SSH client.
Clone https://github.com/WildWalnutTechnology/PAC.git to ~/PAC.
If the path exists, check its origin, branch and local edits first. Do not overwrite anything.
Compare the revision with the server. In PAC/clients/desktop run npm ci, npm run build and npm start.
Verify the packaged PAC Community window appears and tell me where to find the app.
Keep this tunnel open in a separate local terminal.
ssh -NT -o ExitOnForwardFailure=yes -L 127.0.0.1:13773:127.0.0.1:13773 pac@server.example.com
Check for HTTP 200 at http://127.0.0.1:13773/ locally. Do not kill unknown processes using the port.
Guide me to run pnpm pair myself in ~/PAC on the server and paste the link in Add server.
Do not read pairing data, private keys or passwords, change the server or disable system protections.
Help me restart the app, reopen the saved server and understand how to restore SSH next time.
```

</details>

<details>
<summary><strong>D · Diagnose a connection problem from an agent with access to both machines</strong></summary>

```text
Diagnose a PAC Community connection problem in read-only mode. The SSH destination is pac@server.example.com.
Do not reinstall, delete data, reset repositories, stop processes, expose ports or change security settings.
On the server, check the ACO user, process, loopback listeners on 13773 and 3774 and the home page HTTP status.
Locally, check the SSH tunnel, port 13773 for conflicts, the home page HTTP status and the app's message.
Compare revisions and Node versions. For pairing, check only the user, data directory and port mapping.
Do not read, print or request full logs, pairing links, cookies, passwords or keys.
Report observations, the likely cause, the smallest fix and a way to verify it.
Label each command with the machine where it belongs.
```

</details>

### Troubleshooting

| Symptom | Where to start |
| --- | --- |
| A new SSH session finds the wrong Node or cannot find pnpm | On the server, check `node -v` and `command -v pnpm`. For the user installation in this guide, run `export PATH="$HOME/.local/pac-node26/bin:$PATH"` |
| `npm ci` fails or the app never appears | On your computer, confirm you are in `PAC/clients/desktop` with access to GitHub and npm and a graphical desktop session. Check the first error |
| Linux reports `SUID sandbox helper` at launch | Run the client as a regular user in a graphical session with a working Electron sandbox. If local policy blocks it, use the browser pairing option above or a compatible desktop. Keep sandbox protections on |
| The tunnel reports `Address already in use` | Check for an existing tunnel or use the alternate local port in step 8. Leave unfamiliar processes alone |
| **Unable to connect** | Run the HTTP check from step 7 on the server, then on your computer. If the server fails, check ACO. If only the local check fails, inspect terminal C |
| The link expired or was already used | Run `pnpm pair` as the same server user. For an existing entry, choose **Pair again** |
| The app reports a different server | Stop pairing and verify your SSH host and port forwarding. Add a new entry only after confirming the host changed |

## Commercial use

This repository contains the PAC App desktop source and the ACO cloud system. Mobile is still being refined and its source is not yet available.

You may use, modify and share PAC’s original work for personal projects, noncommercial teaching and research under the [community license](LICENSE). Business use, paid client work, commercial integration, paid hosting and resale require a separate written license and payment in advance. [Contact us](mailto:support@pac.computer?subject=PAC%20commercial%20license) with your use case and deployment size.

PAC is an unofficial derivative of [T3 Code](https://github.com/pingdotgg/t3code), independent of and not endorsed or maintained by T3 Tools, Inc. Third-party components retain their own rights and licenses. See the [MIT license](t3/LICENSE) and [third-party notices](THIRD_PARTY_NOTICES.md).

## Acknowledgments

PAC grew out of [T3 Code](https://github.com/pingdotgg/t3code). Thank you to the people who built the workspace and the tools we use every day. [OpenMausBot](https://github.com/milind-soni/OpenMausBot) powers BOT, [Drawnix](https://github.com/plait-board/drawnix) supports visual thinking and [Paper Shaders](https://github.com/paper-design/shaders) brings effects to the canvas.

We also thank the teams behind [EverOS](https://github.com/EverMind-AI/EverOS), [OpenTV](https://github.com/nexu-io/opentv), [OpenDesign](https://github.com/nexu-io/open-design), [Ghostty](https://github.com/ghostty-org/ghostty), [Electron](https://github.com/electron/electron), [Node.js](https://github.com/nodejs/node), [React](https://github.com/facebook/react), [Effect](https://github.com/Effect-TS/effect), [Vite](https://github.com/vitejs/vite), [pnpm](https://github.com/pnpm/pnpm), [Go](https://go.dev/), [VLC](https://www.videolan.org/vlc/) and the many libraries, fonts, icons and recordings in our [third-party notices](THIRD_PARTY_NOTICES.md). Thank you to everyone who maintains, tests, translates and documents these projects.
