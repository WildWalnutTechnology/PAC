<p align="center"><img src="clients/web/public/pac-icons/icon-192x192.png" width="76" height="76" alt="PAC"></p>

<h1 align="center">PAC · Personal Agent Computer</h1>
<h3 align="center">A cloud computer built for you and AI.</h3>

<p align="center">Run Claude Code or Codex on a machine you control. Close your laptop and come back to the same workspace, files and terminal from your browser.</p>

<p align="center"><a href="README.md">简体中文</a> · <a href="#deploy">Deploy</a> · <a href="https://www.pac.computer">Website</a> · <a href="LICENSE">License</a></p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/desktop-dark.png">
  <img alt="The self-hosted PAC desktop" src="docs/desktop.png" width="100%">
</picture>

This self-hosted preview includes the **ACO (AgentCloudOS) server** and **PAC App for the browser**. The server runs your projects. You provide the machine, storage, network, agent CLIs and model accounts. No PAC account or hosted subscription is required.

> **Product analytics are on by default.** PAC receives a random browser ID, feature usage, outcomes, timings and version information through PostHog in the US. Turn it off in the first notice or in Settings → Data & privacy → Usage data. Build with `VITE_PAC_POSTHOG_TOKEN='' pnpm build` to disable it before first use. [Event fields and choices](shared/pac-analytics/README.md).

## Deploy

Use a dedicated, unprivileged account on an isolated Linux x86_64 machine or try it locally on a Mac. Install Git, Node.js 26.5 or later within the 26.x series, and pnpm 12.26.0. Native builds may need Python 3, make and a C++ compiler. The terminal and agents can access files available to that OS user. Keep the HTTP and device ports on loopback.

```sh
npm install --global pnpm@12.26.0
git clone https://github.com/WildWalnutTechnology/PAC.git
cd PAC
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

For local use, open the full pairing URL printed at startup. For a remote server, keep the process running and forward the web port from your computer.

```sh
ssh -NT -o ExitOnForwardFailure=yes -L 127.0.0.1:13773:127.0.0.1:13773 user@server
```

From a second shell on the server, run `cd PAC && pnpm pair`. Open the complete one-time URL in your local browser within five minutes. Keep pairing URLs, QR codes and server logs private. Select **Open desktop**, create a folder in Files, and refresh to check persistence.

Install and sign in to your preferred CLI as the same OS user. Choose **Set up an agent** in PAC. Keep ACO running for continuing tasks. For a persistent Linux service, backups and recovery, see [operations](docs/operations.md) (Chinese). Data defaults to `~/.pac-community`. Use `PAC_DATA_DIR` for a different absolute path and `PAC_PORT` for a different server port. Apply the same settings when pairing. The separate device channel uses loopback port 3774.

## What's included

- Work in a shared project directory, run commands and review agent output.
- Build [Calendar, PAC Docs, PAC Sheets and PAC Board](aco/apps/README.md) locally with Docker. Back up their data volumes separately. Docker is optional for the core workspace.
- Hosted billing, PAC Router credits, hosted memory inference, relays, managed domains, official image downloads and automatic updates are excluded. This distribution omits native clients, OpenMausBot, the full graphical remote desktop and OS provisioning. Some related controls require separate components.
- You pay your own provider and infrastructure costs. Installation, provider catalogs, external resources and features you enable may contact third parties.

## License

PAC's original work is [source-available for noncommercial use](LICENSE). Commercial use, including business operations, paid client work, hosting and resale, requires a separate paid written license in advance. [Contact us](mailto:support@pac.computer?subject=PAC%20commercial%20license) with your intended use and deployment size.

PAC is an unofficial derivative of [T3 Code](https://github.com/pingdotgg/t3code), independent of and not endorsed or maintained by T3 Tools, Inc. Third-party components retain their own rights and licenses. See the [MIT license](t3/LICENSE) and [third-party notices](THIRD_PARTY_NOTICES.md).
