<p align="center">
  <strong>PAC · Personal Agent Computer</strong> &nbsp; · &nbsp; <a href="#deploy">Deploy</a> &nbsp; · &nbsp; <a href="https://www.pac.computer/">Website</a> &nbsp; · &nbsp; <a href="README.zh-CN.md">简体中文</a> &nbsp; · &nbsp; <a href="#commercial-use">Commercial use</a>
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

Build ACO on your server first, then build PAC App on your own computer. Once paired, restore your SSH tunnel and choose the saved server to reconnect.

| Machine | Requirements |
| --- | --- |
| Cloud server | **Minimum 4 CPU cores and 8 GB RAM.** We recommend Ubuntu Server 24.04 LTS x86_64, around 20 GB free for the build, plus space for projects and backups. Install Git, SSH, Node.js 26.5.0 or later within 26.x and pnpm 12.26.0. Docker is optional. |
| Your computer | A macOS, Windows or Linux desktop with Git, Node.js 26.x, npm and an SSH client. The build downloads Electron for your current OS and architecture. |

Run ACO as a dedicated, unprivileged user on an isolated host. **Paired devices can run commands and access files with that user’s permissions.** Keep ports 13773 and 3774 on loopback. Leave memory available for compilation on an 8 GB host and build optional apps one at a time.

> **Product analytics are on by default.** PAC receives a random ID, feature events, results and versions through PostHog in the US. Events exclude chats, file contents and secrets. Opt out in the first notice or in Settings → Data & privacy → Usage data. To disable reporting before the first connection, build the server with `VITE_PAC_POSTHOG_TOKEN='' pnpm build`. [Fields, network metadata and opt-out](shared/pac-analytics/README.md)

### Build ACO on your server

Connect to the server over SSH. On a new Ubuntu host, install the build tools with `sudo apt update && sudo apt install -y git ca-certificates curl xz-utils python3 build-essential`. Set up [Node.js 26.x](https://nodejs.org/en/download) under your own user account, then run `npm install -g pnpm@12.26.0`. [Detailed Ubuntu setup](docs/ubuntu.md) (Chinese).

```sh
cd "$HOME"
node --version
pnpm --version
git clone https://github.com/WildWalnutTechnology/PAC.git
cd PAC
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

Keep this process running after the pairing URL appears. For jobs that should continue after you disconnect, configure the [systemd user service](docs/ubuntu.md#3-首次启动与持久运行). Generate a fresh pairing link when your local app is ready.

### Build PAC App on your computer

Open a new local terminal. The [desktop client](clients/desktop/README.md) is a standalone npm project.

```sh
git clone https://github.com/WildWalnutTechnology/PAC.git
cd PAC/clients/desktop
npm ci
npm run build
npm start
```

The app opens on **Add server**. Next time, launch PAC Community from `clients/desktop/dist/`. If both components run on the same machine, reuse the existing checkout and skip the SSH tunnel.

### Add a server manually

1. **On your computer**, open a separate terminal. Replace `user@server` with your SSH username and hostname. Leave this tunnel running. A quiet terminal is normal.

   ```sh
   ssh -NT -o ExitOnForwardFailure=yes -L 127.0.0.1:13773:127.0.0.1:13773 user@server
   ```

2. **On your server**, open a second SSH session as the same user running ACO.

   ```sh
   cd "$HOME/PAC"
   pnpm pair
   ```

3. **In PAC App**, name the server and paste the entire URL starting with `http://127.0.0.1:13773/pair#token=` within five minutes. Leave the loopback address unchanged. Click **Connect and save**. The URL works once. Keep it out of screenshots, logs and support tickets.
4. Create a folder in Files. Choose **Servers**, reopen your server and check that the folder is still there. When a session expires, run `pnpm pair` again and select **Pair again**.

<details>
<summary><strong>Add a second server or use a browser</strong></summary>

Use a separate local port for each server. For instance, forward local port 23773 to the second server’s port 13773.

```sh
ssh -NT -o ExitOnForwardFailure=yes -L 127.0.0.1:23773:127.0.0.1:13773 user@second-server
```

Run `PAC_LOCAL_PORT=23773 pnpm pair` from the PAC directory on the second server and choose **Add server**. Removing an entry clears its local connection and session. Remote files and running jobs stay in place.

To use a browser, open a fresh full pairing URL on your computer. The app and browser each need their own link.

</details>

### Operations and scope

- ACO stores its data in `~/.pac-community/` on the server by default. Back up app volumes and CLI settings separately. [Operations, ports, backups and recovery](docs/operations.md) (Chinese).
- PAC App uses HTTP and WebSocket over your SSH tunnel. It requires no PAC login, managed relay, WebRTC, STUN or TURN. Each saved server has its own session.
- This preview includes the desktop client, web workspace, ACO server, App SDK and four optional apps. It excludes graphical remote control, OpenMausBot, hosted memory inference, PAC Router, provisioning, billing and automatic updates. The tour combines official workflow illustrations with real community app screens using fictional examples.

## Commercial use

You may use, modify and share PAC’s original work for personal projects, noncommercial teaching and research under the [community license](LICENSE). Business use, paid client work, commercial integration, paid hosting and resale require a separate written license and payment in advance. [Contact us](mailto:support@pac.computer?subject=PAC%20commercial%20license) with your use case and deployment size.

PAC is an unofficial derivative of [T3 Code](https://github.com/pingdotgg/t3code), independent of and not endorsed or maintained by T3 Tools, Inc. Third-party components retain their own rights and licenses. See the [MIT license](t3/LICENSE) and [third-party notices](THIRD_PARTY_NOTICES.md).
