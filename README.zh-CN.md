# PAC · Personal Agent Computer

**PAC 是一台你和 Agent 共用的云电脑。** 在本地打开 PAC App，让 Claude Code 复现一个失败的测试，就可以合上电脑去忙别的事。云端运行着 ACO（AgentCloudOS）。回来时，打开原来的项目，就能看到那次对话、终端输出和改过的文件。

[English](README.md) &nbsp; · &nbsp; [功能介绍](#用-pac-做什么) &nbsp; · &nbsp; [让 Agent 安装](#agent-提示词) &nbsp; · &nbsp; [手动安装](#在服务器构建-aco) &nbsp; · &nbsp; [工程指南](#工程指南) &nbsp; · &nbsp; [使用许可](#商用授权)

<p align="center">
  <img src="docs/showcase/pac-hero-zh.jpg" width="720" alt="PAC 云电脑桌面，可打开文件、终端和应用中心">
</p>

**[在 pac.computer 购买配好的云电脑 ↗](https://www.pac.computer/computers/new)** &nbsp; · &nbsp; [比较套餐](https://www.pac.computer/pricing) &nbsp; · &nbsp; [用自己的服务器部署](#开始部署)

要让任务在断开连接后继续执行，请把 ACO 配成常驻服务。遇到需要你批准的操作、模型额度耗尽或主机关机时，任务仍可能暂停。

## 用 PAC 做什么

### 在 PAC ADE 里和 Claude 一起写代码

PAC ADE 把对话、项目文件、终端和 Git 改动放在同一个开发环境里。比如，让 **Claude Code** 先复现一个问题，你可以看它执行的命令，再逐行检查代码差异，决定保留哪些修改。在同一个项目里也能切换到 Codex 等其他 Agent。各工具在云端分别登录自己的账号。

<p align="center">
  <img src="docs/showcase/pac-ade-zh.jpg" width="590" alt="PAC ADE 中的项目、Agent 对话和模型选择">
</p>

### 给 BOT 分工，给 Agent 一个专用邮箱

**PAC BOT** 可以分角色工作，按计划执行固定任务，也能一起进群讨论。比如，一个 BOT 整理用户反馈，一个复现问题，另一个根据验证结果起草更新说明。

**Agent 专属邮箱**让 Agent 有自己的邮件地址。开通后，它可以检索来信、读取附件，在额度内回复或发送邮件。先用 `pac_mail_status` 查看邮箱地址、收发状态和剩余额度。自托管源码包含邮件工具，安装 ACO 不会自动开通邮箱。发送前请核对收件人和附件。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/showcase/pac-bots-dark-zh.webp">
    <img src="docs/showcase/pac-bots-light-zh.webp" width="760" alt="多个 PAC BOT 在群聊里一起定位草稿丢失的原因">
  </picture>
</p>

### 用 AI 原生应用把想法做成作品

办一场咖啡节，从活动策划、收支测算到海报和招商演示，你和 Agent 都能直接编辑同一份作品。

| 应用 | 可以一起做的事 |
| --- | --- |
| [**PAC Design**](aco/apps/paper/) | 用组件搭活动落地页，让 Agent 调整网格，再用不同宽度预览排版。 |
| [**PAC Art**](aco/apps/art/) | 把参考图放上画布，用已配置的图像工具生成几版海报，选一张继续修改、导出。 |
| [**PAC Docs**](aco/apps/docs/) | 起草活动策划书，在段落旁批注，需要时恢复历史版本。 |
| [**PAC Sheet**](aco/apps/sheets/) | 用公式测算门票收入和场地成本，再做图表和数据透视表。应用列表里显示为 **PAC Sheets**。 |
| [**PAC PPT**](aco/apps/slides/) | 调整幻灯片、图表和演讲备注，直接放映，或保存为 PPTX、导出 PDF。 |

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/showcase/pac-ppt-dark-zh.webp">
    <img src="docs/showcase/pac-ppt-light-zh.webp" width="760" alt="PAC PPT 中的幻灯片编辑区、格式工具和备注栏">
  </picture>
</p>

[查看全部九款应用](aco/apps/README.md) &nbsp; · &nbsp; [产品图集](docs/showcase/README.md) &nbsp; · &nbsp; [开发自己的应用](aco/app-sdk/README.md)

<details>
<summary>展开看咖啡节方案、预算、日历和项目文件</summary>

![用 PAC Docs 写活动方案，在 PAC Board 里拆解分工](docs/showcase/pac-plan-zh.jpg)

![在 PAC Sheets 里分析收支，用日历安排开幕日程](docs/showcase/pac-data-zh.jpg)

![自己上传的素材和 Agent 生成的文件都保存在云电脑上](docs/showcase/pac-drive-zh.jpg)

</details>

## 开始部署

**云电脑最低配置为 4 核 CPU、8 GB 内存。** 建议使用独立的 x86_64 Linux 主机，构建前至少留出 20 GB 可用磁盘。项目、容器和备份需要额外空间。大项目、镜像构建和多个 BOT 同时运行时，建议增加内存。

| 位置 | 准备什么 | 在这里运行什么 |
| --- | --- | --- |
| 云电脑 | Debian 13 或 Ubuntu Server 24.04 LTS，能通过 SSH 登录的普通用户，Git、Node.js 26.x（至少 26.5.0）、pnpm 12.26.0 | ACO、项目文件、模型 CLI 和可选应用 |
| 本地电脑 | 带图形桌面的 macOS、Windows 或 Linux，Git、Node.js 26.x（至少 26.5.0）、npm、SSH 客户端 | PAC App 和连接云端的 SSH 隧道 |

**想直接开始做项目？** [去 pac.computer 选购已经配好的 PAC 云电脑](https://www.pac.computer/computers/new)，可以跳过下面的源码部署。已有 Linux 服务器，也可以按下文自托管，通过 SSH 连接，无需 PAC 账号。两台机器都要能访问 GitHub 和软件包源。基础部署无需 Docker。

[让 Agent 安装](#agent-提示词) · [部署云端](#在服务器构建-aco) · [安装本地](#本地构建-pac-app) · [配对验收](#手动添加服务器) · [第一次使用 Agent](#第一次使用-agent) · [排查问题](#排查问题)

> **权限和费用。** 配对后的设备可以用服务端用户的权限执行命令和访问文件。不要用 root 运行 ACO，也不要把 13773 或 3774 开放到公网。主机、流量和模型费用由部署者承担。只验证连接和文件时，无需配置模型。

> **产品分析默认开启。** 首次连接后，PAC 通过美国的 PostHog 接收随机标识、功能事件、操作结果和版本等信息。事件不含聊天、文件内容或密钥。可在首次提示或「设置 → 数据与隐私 → 使用数据」关闭。希望首次连接就不发送数据，请在服务器把下方构建命令换成 `VITE_PAC_POSTHOG_TOKEN='' pnpm build`。[查看字段、网络信息和退出方式](shared/pac-analytics/README.md)

### Agent 提示词

#### A · 从本机安装云端和桌面端

把下面整段交给**能在本地执行命令并通过 SSH 连接服务器的编程 Agent**，先替换前三行。最方便的是提供已配置好的 SSH 别名，例如 `pac-box`。也可以给出 `普通用户名@主机地址`、端口、核对过的主机指纹和必要的密钥文件**路径**。

| 手里有什么 | 交给 Agent 前怎么准备 |
| --- | --- |
| SSH 密钥或密码 | 通过服务商提供的独立渠道核对主机指纹，先自己登录一次。把密钥加载到本机 SSH Agent，或在 SSH 终端提示时亲自输入密码。 |
| 只有 root 账号和密码 | 自己在私密终端登录，安装系统依赖并创建专用普通用户。Debian 或 Ubuntu 可以执行 `adduser pac`。配置好新用户的 SSH 登录，在另一个终端验证后，用普通用户运行 PAC。 |
| sudo 提示、模型登录或配对链接 | 分别在终端、模型供应商的授权页面和 PAC App 内完成。root 密码、sudo 密码、私钥内容、密钥口令、验证码和配对链接都不要写进对话、脚本或日志。 |

```text
SSH 目标为 pac@server.example.com，也可以换成我配置好的别名。
SSH 端口为 22，提供别名时沿用本机 SSH 配置。
认证方式为本机 SSH Agent，主机指纹为 <已核对的 SHA256 指纹>。
请根据 https://github.com/WildWalnutTechnology/PAC 当前的 README，帮我安装 PAC。
两台机器各用独立的 ~/PAC 目录。执行时标明本地和云端。
核对 SSH 主机指纹，不匹配就停止。保留主机校验。
不要索取或输出密码、私钥、口令、验证码、配对链接或会话数据。
需要密码或 sudo 时给出命令，由我自己在私密终端输入。
先检查目录、端口和现有服务，不覆盖已有文件，不丢弃本地修改，不停止其他服务，
不改 SSH、防火墙和账户设置，不购买服务。
云端检查 x86_64 Linux、至少 4 核 8 GB 内存、20 GB 可用磁盘和非 root 用户。
按 README 核对系统依赖、Git、Node 26.x（至少 26.5.0）、npm 和 pnpm 12.26.0。
克隆 main，记下完整提交号，两端使用同一提交。
在云端仓库根目录依次运行 pnpm install --frozen-lockfile 和 pnpm build。
保持 pnpm start 运行，抑制标准输出，避免配对信息进入日志。
验证服务只监听回环地址，http://127.0.0.1:13773/ 返回 HTTP 200。未经许可不设置常驻服务。
本地确认 Git、Node 26.x、npm、SSH 和图形桌面。在 clients/desktop 里依次执行
npm ci、npm run build、npm start，确认显示「添加服务器」。
在本地保持以下隧道，按我的信息替换 SSH 目标和端口。
ssh -NT -o ExitOnForwardFailure=yes -L 127.0.0.1:13773:127.0.0.1:13773 pac@server.example.com
确认本地也返回 HTTP 200。引导我另开 SSH 终端，在云端 ~/PAC 亲自运行 pnpm pair，
把链接直接粘贴到 PAC App。不要读取或转述这个链接。
引导我在「文件 → 文稿」新建 pac-check，重新连接后确认目录还在。
不安装可选应用，不发邮件，不调用付费模型。最后列出两端提交号、工具版本、构建结果、
应用位置、重连和停止方式，以及未验证项。
```

**只装一端？** 可以直接复制[云端安装、本地安装或连接排障提示词](#更多-agent-提示词)。希望手动操作，按下面的步骤依次执行。

### 在服务器构建 ACO

**1. 在本机打开终端 A，登录云端。** 以下示例的 `pac@server.example.com` 代表「普通用户名@服务器地址」，每处都应换成自己的值。首次连接前，通过服务商提供的独立渠道核对主机指纹。如果 SSH 端口是 2222，在每条 `ssh` 命令的 `ssh` 后加 `-p 2222`。

```sh
ssh pac@server.example.com
```

登录后，终端 A 的命令都在**服务器**上执行。先确认系统、用户、CPU、内存和主目录所在磁盘。

```sh
whoami
cat /etc/os-release
uname -m
nproc
free -h
df -h "$HOME"
```

**2. 在云端准备工具。** Debian 13 和 Ubuntu 24.04 上，由管理员安装下列系统软件。普通用户没有 sudo 权限时，请管理员单独完成这一步。已配好 SSH 的主机沿用原有配置。

```sh
sudo apt update
sudo apt install -y git ca-certificates curl xz-utils python3 build-essential libatomic1
```

切回运行 ACO 的普通用户。若 `node --version` 缺失、低于 26.5.0 或不是 26.x，请先按 [Linux x64 安装步骤](docs/ubuntu.md#2-安装-nodejs-和-pnpm) 在用户目录安装 Node 和 pnpm。已有合适的 Node 时，只需补上缺少的 pnpm。若已装好 pnpm 12.26.0，跳过第三行。

```sh
node --version
npm --version
npm install -g pnpm@12.26.0
pnpm --version
```

最后一行应显示 `12.26.0`。遇到权限错误，请使用用户目录中的 Node。

**3. 在终端 A 构建并启动。** 首次安装使用空闲路径 `~/PAC`。若已存在同名目录，先确认它的来源与本地修改，再按[更新说明](docs/operations.md)操作。以下每步成功后再继续，4 核 8 GB 主机构建期间请避免同时编译其他大型项目。

```sh
cd "$HOME"
git clone https://github.com/WildWalnutTechnology/PAC.git
cd PAC
git rev-parse HEAD
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

看到 `Pairing URL` 后，**保留终端 A**。前台进程退出后服务也会停止。配对链接有时效，等 App 构建好再生成一条。希望关闭 SSH 后继续运行，请先完成首次验收，再按 [systemd 用户服务](docs/ubuntu.md#3-首次启动与持久运行) 切换，避免启动两个实例。

### 本地构建 PAC App

**4. 回到自己的电脑，另开终端 B。** 不要在这里登录服务器。macOS 用「终端」，Windows 用 PowerShell，Linux 用图形桌面里的终端。安装 [Git](https://git-scm.com/downloads)、[Node.js 26.x](https://nodejs.org/en/download) 和 SSH 客户端后，重新打开终端。先检查工具是否可用。

```sh
git --version
node --version
npm --version
ssh -V
```

**5. 在终端 B 单独克隆并打包。** 本机只需在 `clients/desktop` 安装依赖。对比两端 `git rev-parse` 的输出，首次部署建议用相同提交。Windows 如果提示不允许运行 `npm.ps1`，可把下方 `npm` 换成 `npm.cmd`。

```sh
cd "$HOME"
git clone https://github.com/WildWalnutTechnology/PAC.git
cd PAC/clients/desktop
git rev-parse HEAD
npm ci
npm run build
npm start
```

第一次构建会下载 Electron。看到 **添加服务器** 窗口就可以继续，先别关闭终端 B。以后可直接打开 `PAC/clients/desktop/dist/` 下对应系统和架构的应用，保留整个输出目录。[桌面端说明](clients/desktop/README.md)

| 本地系统 | 应用路径示例，相对于 `dist/` |
| --- | --- |
| macOS，Apple 芯片 | `PAC Community-darwin-arm64/PAC Community.app` |
| Linux，x86_64 | `PAC Community-linux-x64/PAC Community` |
| Windows，x64 | `PAC Community-win32-x64/PAC Community.exe` |

如果 ACO 和 App 都在同一台带桌面的 Linux 电脑上，复用已有仓库，在 `~/PAC/clients/desktop` 执行上面三条 npm 命令。跳过隧道和第二次 SSH 登录，直接在另一个本机终端执行第 7 步的配对命令。

### 手动添加服务器

**6. 本机终端 C，打开 SSH 隧道。** 它把本机的 13773 转发到云端的 13773。保持此窗口运行。成功时通常没有输出，按 Ctrl+C 会断开。

```sh
ssh -NT -o ExitOnForwardFailure=yes -L 127.0.0.1:13773:127.0.0.1:13773 pac@server.example.com
```

**7. 本机终端 D，先检查隧道，再登录云端。** 保持 A、B、C 运行，在新的本机终端执行下面的检查。

```sh
node -e "fetch('http://127.0.0.1:13773/').then(r => console.log('HTTP', r.status))"
```

看到 `HTTP 200` 后，在终端 D 登录云端。使用终端 A 中运行 ACO 的同一用户。

```sh
ssh pac@server.example.com
```

现在终端 D 已在**云端**，执行以下命令。自定义过 `PAC_DATA_DIR` 时，这里也要使用启动 ACO 时的值。

```sh
cd "$HOME/PAC"
pnpm pair
```

**8. 在本机 PAC App 里完成配对。**

1. 点击「添加服务器」，名称可以填「我的 Debian」。
2. 复制终端 D 中 `Pair URL` 后的完整链接，包括 `#token=` 后的内容。链接以 `http://127.0.0.1:13773/pair#token=` 开头。保留 `127.0.0.1`，它指向本机 SSH 隧道。
3. 在 5 分钟内粘贴到「一次性配对链接」，点击「连接并保存」。链接只能使用一次，**请勿发给 Agent、贴到工单或放进截图**。
4. 在「文件 → 文稿」中新建 `pac-check` 文件夹。返回「服务器」，点击刚保存的名称，确认文件夹仍在。还可以在终端 D 执行以下命令，看到 `PAC OK` 后关闭该终端。

```sh
test -d "$HOME/.pac-community/workspace/Documents/pac-check" && echo "PAC OK"
```

**下次连接**时，确认云端 ACO 仍在运行，重新打开终端 C 的隧道，启动 PAC App 并点击已保存的服务器。只有会话失效时才需生成新链接，选择「重新配对」。移除服务器仅清除本机的连接记录和会话，服务器上的文件仍保留。

<details>
<summary>查看配对界面</summary>

![本地 PAC App 的添加服务器窗口，填写名称并粘贴一次性配对链接](docs/showcase/pac-connect-zh.jpg)

</details>

<details>
<summary><strong>添加第二台机器，或用浏览器打开</strong></summary>

每台机器使用不同的本地端口。例如第二台服务器仍监听 13773，在本机用 23773 连接。

```sh
ssh -NT -o ExitOnForwardFailure=yes -L 127.0.0.1:23773:127.0.0.1:13773 user@second-server
```

在第二台服务器的 PAC 目录执行 `PAC_LOCAL_PORT=23773 pnpm pair`。回到 App 点击「添加服务器」并粘贴新链接。移除服务器只清除本机的连接信息和会话，服务器上的文件和任务保留。

也可以在本机浏览器打开一个新生成的完整链接。App 和浏览器的登录状态相互独立，各需一条链接。同机操作可省略 SSH 隧道。

</details>

### 第一次使用 Agent

只想验证部署时，完成上面的文件夹测试就够了。要在 PAC 里使用模型，请在**已连接的工作区**打开「设置 → 模型与 Agent → Agent」。

1. 选择 Codex 或 Claude Code。「未安装」时展开「安装」，确认工具名称后安装。如果工具尚未启用，先点「启用」或「添加 Agent」。
2. 回到云端 SSH 终端，用**运行 ACO 的普通用户**选下面一组命令登录。若 CLI 已登录，可直接刷新状态。刚安装完找不到命令时，先运行 `export PATH="$HOME/.local/bin:$PATH"`。

**还要让 PAC BOT 使用同一个模型工具？** 登录前先[指定独立的模型配置目录](docs/ubuntu.md#5-让-bot-使用模型工具)，让 SSH 里的 CLI 和 ACO 服务使用同一路径。只在 SSH 里登录，BOT 可能仍然提示需要授权。

**使用 Codex**，在本机浏览器完成设备授权。

```sh
codex --version
codex login --device-auth
```

**或使用 Claude Code**，按终端给出的指引在自己的浏览器中完成授权。

```sh
claude --version
claude auth login
```

登录或验证码只在供应商指定的页面和终端使用。回到 PAC 刷新状态，确认工具已「可用」。在「探索」里点「新聊天」，从输入框下方「选择模型」中选择刚配置的模型。实际调用可能消耗订阅额度或产生 API 费用。

**第一条对话**可以用下面的提示词验证读写。执行前先看清权限请求。完成后，在同一会话的「项目文件」里打开 `pac-hello.md` 核对内容。新聊天有自己的工作目录，文件可能不会出现在「文稿」中。

```text
只在当前工作目录新建 pac-hello.md。如果已经存在，请停止，不要覆盖。
文件只写一行 PAC-OK。创建后重新读取它，告诉我绝对路径和第一行。
不要修改其他文件、安装软件、联网或提交 Git。没有写入权限时直接说明。
```

## 工程指南

### 安装时构建了什么

1. **云端构建。** `pnpm install --frozen-lockfile` 按[工作区清单](pnpm-workspace.yaml)和[锁文件](pnpm-lock.yaml)安装依赖。保留 Python 3、Make 和 C/C++ 编译工具，以便终端等原生模块需要时能在本机编译。[构建脚本](tools/build.mjs)用自托管配置构建[渲染层](clients/web/)，打包 [ACO 服务端](aco/server/)，再把界面复制到 `aco/server/dist/client`。构建后要保留源码目录和已安装的依赖。
2. **启动和配对。** [启动脚本](tools/start.mjs)以普通用户运行 `aco/server/dist/bin.mjs`，监听 `127.0.0.1:13773`。HTTP 和 WebSocket 都走 SSH 隧道。设备通道使用本机 `3774` 端口。`pnpm pair` 读取同一份状态，签发五分钟内有效的一次性链接。无需配置中继或开放公网 Web 端口。
3. **本地桌面。** [clients/desktop](clients/desktop/) 是通过 SSH 连接的 Electron 客户端。`npm ci` 读取它自己的锁文件，`npm run build` 按当前系统和 CPU 架构打包。开发者还可以查看 [PAC App 原生宿主构建说明](clients/native/README.md)和[客户端共用模块](clients/packages/)。仓库根目录的 `pnpm build:native` 单独构建宿主和预加载脚本，不会打包上述 SSH 客户端，也不会签名安装包。
4. **ACO 系统。** [aco/runtime](aco/runtime/) 负责文件、Agent、BOT、邮箱和应用管理。[技能](aco/skills/)和[命令行工具](aco/runtime/src/toolkit/cli/)供 Agent 调用。[设备服务](shared/pac-node/)用 Go 编写，版本见该目录的 `go.mod`。[系统安装](aco/image/)与[更新工具](aco/release/)供制作镜像时使用。`python3 aco/image/self-host/build.py ./aco-host` 可以在新路径生成运维工具。普通用户按上文部署无需执行装机脚本或配置签名更新。

### 按需启用功能

| 功能 | 依赖和验证方法 |
| --- | --- |
| Claude Code、Codex | 用运行 ACO 的用户安装和登录。在 SSH 终端检查 CLI，确保常驻服务使用同样的 `PATH`，再做一次[文件读写测试](#第一次使用-agent)。 |
| PAC BOT | x86_64 Linux 需要 Bash、Git、npm、Corepack 和位于 `/usr/bin/bwrap` 的 Bubblewrap。根目录运行 `pnpm build:bots`，脚本检查用户命名空间，拉取锁定版本的 OpenMausBot 子模块，将界面和服务端构建到 `.pac-build/openmausbot/`。请先[准备 BOT 工具](docs/ubuntu.md#4-可选的-bot-工具)，预留额外内存和磁盘。等任务结束后重启 ACO，接入支持的模型，先试一个 BOT 再设置定时任务。 |
| AI 原生应用 | 在独立环境安装 Docker Engine 和 Buildx。确认运行 ACO 的用户可以执行 `docker info` 和 `docker buildx version`，再到应用中心按需构建本地镜像。生成图片还需配置兼容的工具和授权。[应用依赖和构建步骤](aco/apps/README.md) |
| Agent 专属邮箱 | [邮件模块](aco/runtime/src/mail/)需要已开通的邮箱。未接入的自托管机器会提示邮件服务尚未配置。 |

### 常驻运行、备份和恢复

首次连接后，先停止自己的前台进程，再按[常驻服务说明](docs/ubuntu.md#3-首次启动与持久运行)配置 systemd 用户服务。下次访问时重新建立 SSH 隧道。

- **数据目录**默认为 `~/.pac-community/`。`workspace/` 放工作文件，`state/` 放服务端数据，`system/` 放 Agent 状态。自定义 `PAC_DATA_DIR` 时，启动和配对要指定同一绝对路径。
- **升级前**先让任务完成，停止服务并记录 `git rev-parse HEAD`。完整备份数据目录，另存应用卷和 CLI 配置。在干净的工作树执行 `git pull --ff-only`，两端按相同提交重新构建，复验原有连接和文件。[备份、更新和回退](docs/operations.md#备份更新与回退)
- **构建自检。** 在空闲的 Linux 测试机上以普通用户进入根目录，依次运行 `pnpm test`、`pnpm build` 和 `pnpm test:smoke`。请在 `pnpm start` 之前自检，确保 3774 端口空闲。自检使用临时用户数据目录和回环端口，检查界面资源、首次配对、链接重复使用被拒绝、应用目录、重启后的文件和会话恢复以及退出登录。SSH 隧道和桌面窗口需另行验证。

### 更多 Agent 提示词

<details>
<summary><strong>B · 只交给云服务器上的 Agent</strong></summary>

```text
只在当前 Linux 服务器上部署 ACO，不构建桌面 App。
按 https://github.com/WildWalnutTechnology/PAC 的 README.zh-CN.md 执行。
检查架构、CPU、内存、可用磁盘、SSH、当前用户、Git、编译工具及 Node.js 版本。
使用专用非 root 用户、Node.js 26.5.0 以上的 26.x、pnpm 12.26.0。
缺少系统依赖时先列出管理员需要运行的命令。不要改 SSH 的配置或防火墙。
首次克隆 https://github.com/WildWalnutTechnology/PAC.git 到 ~/PAC。
若目录存在，先核对来源和差异，不覆盖文件，不停止现有服务。
在仓库根目录执行 pnpm install --frozen-lockfile 和 pnpm build。
使用 pnpm start 启动并保持运行，隐藏配对信息，不把启动日志发到聊天。
验证 127.0.0.1:13773 返回 HTTP 200，13773 和 3774 只监听回环地址。
报告版本、提交、运行方式和停止方式。告诉我如何自己运行 pnpm pair。
不要索取密钥、购买服务、安装额外应用或调用付费模型。
```

</details>

<details>
<summary><strong>C · 只交给本地电脑上的 Agent</strong></summary>

```text
只在当前带图形界面的电脑上构建 PAC App。云端 ACO 已启动，SSH 目标为 pac@server.example.com。
核对 Git、Node.js 26.5.0 以上的 26.x、npm 和 SSH 客户端。
从 https://github.com/WildWalnutTechnology/PAC.git 克隆到 ~/PAC。
若目录存在先核对仓库、分支与本地修改，不覆盖。核对提交与云端一致。
在 PAC/clients/desktop 依次运行 npm ci、npm run build、npm start。
确认打包的 PAC Community 窗口出现，告诉我应用的实际路径。
另开终端，保持下面的隧道运行。
ssh -NT -o ExitOnForwardFailure=yes -L 127.0.0.1:13773:127.0.0.1:13773 pac@server.example.com
检查本机 http://127.0.0.1:13773/ 是否返回 HTTP 200。不要关闭未知占用进程。
指导我自己在云端 ~/PAC 运行 pnpm pair，并在「添加服务器」粘贴链接、连接并保存。
不要读取配对信息、私钥或密码，不修改云端，不关闭系统安全功能。
最后指导我重启 App 并从已保存的列表重连，说明以后如何恢复隧道。
```

</details>

<details>
<summary><strong>D · 连接失败时交给能访问两端的 Agent</strong></summary>

```text
请只读诊断 PAC Community 连接失败。SSH 目标为 pac@server.example.com。
不要重装、删数据、重置仓库、停止进程、开启公网端口或更改安全设置。
先检查云端 ACO 用户、进程、127.0.0.1:13773 和 3774 的监听状态、首页 HTTP 状态。
再检查本机 SSH 隧道、13773 是否被别的程序占用、本机首页 HTTP 状态和 App 的提示。
比对两端提交与 Node 版本。若涉及配对，只核对用户、数据目录和端口是否一致。
不要读取、打印或索取完整日志、配对链接、Cookie、密码或密钥。
按「已证实的现象、最可能的原因、最小修复、如何复验」回复，标清每条命令在哪台机器执行。
```

</details>

### 排查问题

| 现象 | 从哪里开始检查 |
| --- | --- |
| 新 SSH 窗口里的 Node 版本不对，或找不到 pnpm | 云端运行 `node -v` 和 `command -v pnpm`。按本指南安装过 Node 时，先执行 `export PATH="$HOME/.local/pac-node26/bin:$PATH"` |
| `npm ci` 失败，或看不到 App | 本机确认当前目录是 `PAC/clients/desktop`，可以访问 npm 和 GitHub，且在有图形界面的系统里启动。先看第一条报错 |
| Linux 启动时提示 `SUID sandbox helper` | 请用普通用户在支持 Electron 沙箱的图形桌面上启动。如果系统策略不允许，可按上文方法用浏览器配对，或换用兼容的桌面环境。保留沙箱保护 |
| 隧道提示 `Address already in use` | 本机检查是否已有隧道，或按上面的多服务器示例换本地端口。不要直接终止未知进程 |
| 「无法连接」 | 先在云端、再在本机分别执行第 7 步的 HTTP 检查。云端失败先看 ACO。只有本机失败时检查终端 C |
| 链接失效或已使用 | 用同一云端用户重新运行 `pnpm pair`。已保存的条目选「重新配对」 |
| 提示连接到另一台服务器 | 停止配对，核实 SSH 目标和转发端口。确认主机确实已更换后再添加新条目 |

## 商用授权

本仓库公开 PAC App 桌面端和云端 ACO 系统源码。Mobile 版本仍在优化中，暂不开源。

PAC 原创部分允许个人项目、非商业教学和研究免费使用、修改及分享。企业内部业务、客户付费项目、商业集成、收费托管或转售，需要事先签订书面许可并支付约定的版权许可费。请联系 [support@pac.computer](mailto:support@pac.computer?subject=PAC%20commercial%20license)，说明用途和部署规模。

[社区许可](LICENSE)只适用于 PAC 原创部分。[第三方组件](THIRD_PARTY_NOTICES.md)保留各自授权。PAC 工作区基于 [T3 Code](https://github.com/pingdotgg/t3code) 的 [MIT 许可源码](t3/LICENSE)独立开发，属于非官方衍生项目，与 T3 Tools, Inc. 无隶属、维护或背书关系。

## 致谢

PAC 从 [T3 Code](https://github.com/pingdotgg/t3code) 出发。感谢它的贡献者打下工作区的基础，感谢 [OpenMausBot](https://github.com/milind-soni/OpenMausBot) 为 BOT 提供运行能力，感谢 [Drawnix](https://github.com/plait-board/drawnix) 带来的画板与思维导图，以及 [Paper Shaders](https://github.com/paper-design/shaders) 带来的画布效果。

同时感谢 [EverOS](https://github.com/EverMind-AI/EverOS)、[OpenTV](https://github.com/nexu-io/opentv)、[OpenDesign](https://github.com/nexu-io/open-design)、[Ghostty](https://github.com/ghostty-org/ghostty)、[Electron](https://github.com/electron/electron)、[Node.js](https://github.com/nodejs/node)、[React](https://github.com/facebook/react)、[Effect](https://github.com/Effect-TS/effect)、[Vite](https://github.com/vitejs/vite)、[pnpm](https://github.com/pnpm/pnpm)、[Go](https://go.dev/)、[VLC](https://www.videolan.org/vlc/) 以及[第三方声明](THIRD_PARTY_NOTICES.md)中列出的依赖、字体、图标和音效作者。谢谢每一位维护代码、参与测试、翻译和撰写文档的人。
