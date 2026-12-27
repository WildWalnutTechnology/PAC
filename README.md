<p align="center">
  <strong>PAC · Personal Agent Computer</strong> &nbsp; · &nbsp; <a href="#deploy">Deploy</a> &nbsp; · &nbsp; <a href="#agent-prompts">Agent prompts</a> &nbsp; · &nbsp; <a href="https://www.pac.computer/">Website</a> &nbsp; · &nbsp; <a href="README.zh-CN.md">简体中文</a> &nbsp; · &nbsp; <a href="#commercial-use">Commercial use</a>
</p>

![A cloud computer for you and AI. The PAC desktop with Files, Terminal, App Center and four productivity apps.](https://github.com/WildWalnutTechnology/PAC/releases/download/v0.2.0/pac-hero-en.jpg)

**Run your coding agents on your own server.** Start a task in PAC App, close your laptop, and come back to the same conversation, files and terminal. ACO (AgentCloudOS) keeps running on the server. Tasks may pause if a tool needs approval, a provider limit is reached or your host shuts down.

**No PAC account required.** Connect the desktop app to your server over SSH. You provide the machine, storage, network and model accounts. PAC is free for noncommercial use. [Commercial use requires a paid license](#commercial-use).

[Deploy PAC](#deploy) · [Product gallery](docs/showcase/README.md) · [Releases](https://github.com/WildWalnutTechnology/PAC/releases)

![Agent conversations, projects and working files in PAC ADE. Switch CLIs without changing projects.](https://github.com/WildWalnutTechnology/PAC/releases/download/v0.2.0/pac-ade-en.jpg)

Install Claude Code, Codex or another supported CLI on the server and sign in as the OS user running ACO. Ask your agent to investigate a failing test, reproduce it in the terminal, then review the changes line by line. You decide which commands to approve and which edits to keep.

![Write the coffee festival brief in PAC Docs and map the work in PAC Board.](https://github.com/WildWalnutTechnology/PAC/releases/download/v0.2.0/pac-plan-en.jpg)

![Chart costs and revenue in PAC Sheets, then use Calendar to plan opening day.](https://github.com/WildWalnutTechnology/PAC/releases/download/v0.2.0/pac-data-en.jpg)

With Docker on your server, open App Center to build and install PAC Docs, PAC Board, PAC Sheets and Calendar. Back up each app’s volumes separately. [App setup](aco/apps/README.md) · [Build your own app](aco/app-sdk/README.md)

![Your files and agent output share a directory on your own machine.](https://github.com/WildWalnutTechnology/PAC/releases/download/v0.2.0/pac-drive-en.jpg)

![Name the server and paste its one-time pairing link into the local PAC App.](https://github.com/WildWalnutTechnology/PAC/releases/download/v0.2.0/pac-connect-en.jpg)

## Deploy

**The server runs your tasks. Your computer opens the workspace.** Clone the same repository on both machines. After the first build and pairing, start the SSH tunnel and choose the saved server in PAC App whenever you want to reconnect.

[Copy an agent prompt](#agent-prompts) · [Cloud setup](#build-aco-on-your-server) · [Local setup](#build-pac-app-on-your-computer) · [Pair and verify](#add-a-server-manually) · [First agent task](#your-first-agent-task) · [Troubleshooting](#troubleshooting)

| Machine | What you need | What runs here |
| --- | --- | --- |
| Cloud server | **Minimum 4 CPU cores and 8 GB RAM.** Use x86_64 Linux with about 20 GB free for the build, plus space for projects and backups. Set up SSH access for a dedicated, unprivileged user. | Git, Node.js 26.x (26.5.0 or later), pnpm 12.26.0 and ACO. Install a model CLI here when you want to chat with an agent. |
| Your computer | A macOS, Windows or Linux desktop that can reach GitHub, npm and your server over SSH. | Git, Node.js 26.x (26.5.0 or later), the bundled npm, an SSH client and PAC App. |

We tested on two separate Debian 13 x86_64 machines, each with 4 vCPUs, 8 GiB RAM and Node.js 26.15.1. We built both components, paired the app, created a folder and reopened it after restarting the app and restoring SSH. The guide also covers Ubuntu Server 24.04 LTS. Docker is only needed for optional apps.

> **Access and costs.** A paired device can run commands and access files with the server user’s permissions. Run ACO as a regular user. Keep ports 13773 and 3774 off the public internet. You pay for your host, network and model usage. You can verify the connection and file operations without a model account.

> **Product analytics are on by default.** PAC receives a random ID, feature events, results and versions through PostHog in the US. Events exclude chats, file contents and secrets. Opt out in the first notice or in Settings → Data & privacy → Usage data. To disable reporting before the first connection, build the server with `VITE_PAC_POSTHOG_TOKEN='' pnpm build`. [Fields, network metadata and opt-out](shared/pac-analytics/README.md)

### Build ACO on your server

**1. Open terminal A on your computer and sign in to the server.** Replace `pac@server.example.com` everywhere with your own SSH user and host. Verify the host fingerprint through a trusted channel such as your hosting console before accepting it. For a custom SSH port such as 2222, put `-p 2222` immediately after `ssh` in each command.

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
sudo apt install -y git ca-certificates curl xz-utils python3 build-essential
```

Switch back to the regular user who will run ACO. If Node is missing or outside the supported range, install [Node.js 26.x](https://nodejs.org/en/download) in your user account. The [Linux x64 commands](docs/ubuntu.md#2-安装-nodejs-和-pnpm) include a checksum check and pnpm installation. If you already have pnpm 12.26.0, skip the install line.

```sh
node --version
npm --version
npm install -g pnpm@12.26.0
pnpm --version
```

Expect `v26.5.0` or a later 26.x release and `12.26.0`. If npm reports a permission error, use a user-owned Node installation.

**3. Build and start ACO in terminal A.** Start with an unused `~/PAC` path. If it already exists, check the remote and local edits before following the [update guide](docs/operations.md). Continue only when each command succeeds. On an 8 GB machine, avoid other large builds at the same time.

```sh
cd "$HOME"
git clone https://github.com/WildWalnutTechnology/PAC.git
cd PAC
git rev-parse --short HEAD
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

**Leave terminal A open** after `Pairing URL` appears. Stopping this foreground process stops the server. You will generate a fresh link when the app is ready. To keep ACO running after logout, verify the first connection, then switch to the [systemd user service](docs/ubuntu.md#3-首次启动与持久运行). Stop the foreground process before starting the service.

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
git rev-parse --short HEAD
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

### Agent prompts

**Setting up PAC for the first time?** Paste a prompt into a coding assistant you already use. Pick A if it runs on your computer and can SSH into the server. If you run separate assistants on the two machines, use B and then C. Replace `pac@server.example.com` with your SSH destination. Each block is self-contained. Already connected? [Try the first task in PAC](#your-first-agent-task).

#### A · Deploy both sides from your computer

```text
Set up PAC Community from this computer using SSH to reach my server.
SSH destination is pac@server.example.com. Use https://github.com/WildWalnutTechnology/PAC.git
and read its README.md first. Label each step as server or local.
Inspect both machines. If a checkout exists, check origin, commit and uncommitted work.
Do not overwrite or reset anything. Report an existing ACO, port conflicts, changed host
fingerprints or missing SSH access before proceeding with affected steps.

On the server use a dedicated non-root user. Check for at least 4 cores and 8 GB RAM,
free disk space, Git, build tools, Node.js 26.x (26.5.0 or later) and pnpm 12.26.0.
List any actions that need an administrator. Clone to ~/PAC. Run pnpm install --frozen-lockfile,
pnpm build and pnpm start. Keep ACO running on loopback and suppress pairing details.
Locally, clone the same commit and run npm ci, npm run build and npm start in clients/desktop.
Keep this tunnel open in a separate local terminal using my SSH destination.
ssh -NT -o ExitOnForwardFailure=yes -L 127.0.0.1:13773:127.0.0.1:13773 pac@server.example.com

Check that http://127.0.0.1:13773/ returns HTTP 200 on both machines.
Guide me to run pnpm pair myself in ~/PAC in a second SSH session and paste the link into PAC App.
Do not read or relay pairing links, private keys, passwords or codes. Do not open public ports or buy services.
After I connect, guide me to create pac-check in Files → Documents and check it after reconnecting.
Report both commits, build results, the app path, tunnel status and anything still unverified.
```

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
| The tunnel reports `Address already in use` | Check for an existing tunnel or use the alternate local port shown below. Leave unfamiliar processes alone |
| **Unable to connect** | Run the HTTP check from step 7 on the server, then on your computer. If the server fails, check ACO. If only the local check fails, inspect terminal C |
| The link expired or was already used | Run `pnpm pair` as the same server user. For an existing entry, choose **Pair again** |
| The app reports a different server | Stop pairing and verify your SSH host and port forwarding. Add a new entry only after confirming the host changed |

### Operations and scope

- ACO stores its data in `~/.pac-community/` on the server by default. Back up app volumes and CLI settings separately. [Operations, ports, backups and recovery](docs/operations.md) (Chinese).
- PAC App uses HTTP and WebSocket over your SSH tunnel. It requires no PAC login, managed relay, WebRTC, STUN or TURN. Each saved server has its own session.
- This preview includes the desktop client, web workspace, ACO server, App SDK and four optional apps. It excludes graphical remote control, OpenMausBot, hosted memory inference, PAC Router, provisioning, billing and automatic updates. The tour combines official workflow illustrations with real community app screens using fictional examples.

## Commercial use

You may use, modify and share PAC’s original work for personal projects, noncommercial teaching and research under the [community license](LICENSE). Business use, paid client work, commercial integration, paid hosting and resale require a separate written license and payment in advance. [Contact us](mailto:support@pac.computer?subject=PAC%20commercial%20license) with your use case and deployment size.

PAC is an unofficial derivative of [T3 Code](https://github.com/pingdotgg/t3code), independent of and not endorsed or maintained by T3 Tools, Inc. Third-party components retain their own rights and licenses. See the [MIT license](t3/LICENSE) and [third-party notices](THIRD_PARTY_NOTICES.md).
