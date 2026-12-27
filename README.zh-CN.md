<p align="center">
  <strong>PAC · Personal Agent Computer</strong>　 · 　<a href="#开始部署">开始部署</a>　 · 　<a href="#agent-提示词">Agent 提示词</a>　 · 　<a href="https://www.pac.computer/">官网</a>　 · 　<a href="README.md">English</a>　 · 　<a href="#商用授权">商用授权</a>
</p>

![一台为你和 AI 共同打造的云电脑。PAC 桌面、文件、终端、应用中心与四款办公应用。](https://github.com/WildWalnutTechnology/PAC/releases/download/v0.2.0/pac-hero-zh.jpg)

**把项目留在自己的服务器上。** 在电脑上打开 PAC App，接着上次的对话改代码、看文件、跑测试。你可以合上电脑再回来，服务器上的 ACO（AgentCloudOS）和正在运行的任务仍可继续。任务等待授权、模型额度耗尽或主机停机会影响运行。

**自部署版无需 PAC 账号。** 在 App 里手动添加自己的服务器，通过 SSH 隧道连接。你负责主机、存储、网络和模型费用。[查看部署步骤](#开始部署) · [本地看图](docs/showcase/README.md) · [查看版本](https://github.com/WildWalnutTechnology/PAC/releases)

![PAC ADE 把 Agent 对话、项目和工作文件放在一起。可在同一个项目中切换 CLI。](https://github.com/WildWalnutTechnology/PAC/releases/download/v0.2.0/pac-ade-zh.jpg)

在服务器上给运行 ACO 的系统用户安装并登录自己的 Claude Code、Codex 等 CLI。把一条失败的测试交给 Agent，打开终端复现，再逐行看它改了什么。你决定哪些命令可以执行、哪些修改留下。

![从日光咖啡节的活动企划到任务分工。用 PAC Docs 写方案，用 PAC Board 画思维导图。](https://github.com/WildWalnutTechnology/PAC/releases/download/v0.2.0/pac-plan-zh.jpg)

![用 PAC Sheets 汇总收入与成本、绘制趋势图，再用日历安排活动筹备和开幕日程。](https://github.com/WildWalnutTechnology/PAC/releases/download/v0.2.0/pac-data-zh.jpg)

在服务器准备好 Docker 后，从「应用中心」按需构建和安装这四款应用。每款应用的数据卷单独保存。想自己开发应用，可以从 [App SDK](aco/app-sdk/README.md) 开始。[查看应用安装与备份说明](aco/apps/README.md)

![私人云盘。你上传的素材和 Agent 生成的文件都在自己的服务器上。](https://github.com/WildWalnutTechnology/PAC/releases/download/v0.2.0/pac-drive-zh.jpg)

![本地 PAC App 的添加服务器窗口。给服务器起名，粘贴一次性配对链接即可连接。](https://github.com/WildWalnutTechnology/PAC/releases/download/v0.2.0/pac-connect-zh.jpg)

## 开始部署

**服务器负责运行任务，电脑负责打开工作区。** 两边各克隆一次同一个仓库。第一次要构建和配对，以后只要 ACO 在运行、SSH 隧道已连通，就能从 PAC App 打开保存的服务器。

[让 Agent 帮我部署](#agent-提示词) · [云端构建](#在服务器构建-aco) · [本地构建](#本地构建-pac-app) · [连接和验收](#手动添加服务器) · [第一次使用 Agent](#第一次使用-agent) · [排查问题](#排查问题)

| 位置 | 准备什么 | 运行什么 |
| --- | --- | --- |
| 云端 | **最低 4 核 CPU、8 GB 内存**。建议 x86_64 Linux，预留约 20 GB 可用空间，另留项目与备份空间。需要能通过 SSH 登录的专用普通用户 | Node.js 26.5.0 或更高的 26.x、pnpm 12.26.0、Git、ACO。需要 AI 对话时，在这里配置自己的模型 CLI |
| 本地 | 带图形桌面的 macOS、Windows 或 Linux，可访问 GitHub 和 npm，能通过 SSH 登录云端 | Git、Node.js 26.5.0 或更高的 26.x、随附的 npm、SSH 客户端、PAC App |

**实测环境**为两台独立的 Debian 13 x86_64 主机，各 4 核 8 GiB，Node.js 26.15.1。已验证构建、首次配对、创建文件夹、退出重启和 SSH 断线恢复。下文也提供 Ubuntu Server 24.04 LTS 的安装指引。基础部署无需 Docker，可选办公应用才需要它。

> **权限和费用。** 配对后的设备可以用服务端用户的权限执行命令和访问文件。不要用 root 运行 ACO，也不要把 13773 或 3774 开放到公网。主机、流量和模型费用由部署者承担。只验证连接和文件时，无需配置模型。

> **产品分析默认开启。** 首次连接后，PAC 通过美国的 PostHog 接收随机标识、功能事件、操作结果和版本等信息。事件不含聊天、文件内容或密钥。可在首次提示或「设置 → 数据与隐私 → 使用数据」关闭。希望首次连接就不发送数据，请在服务器把下方构建命令换成 `VITE_PAC_POSTHOG_TOKEN='' pnpm build`。[查看字段、网络信息和退出方式](shared/pac-analytics/README.md)

### 在服务器构建 ACO

**1. 在本机打开终端 A，登录云端。** 以下示例的 `pac@server.example.com` 代表「普通用户名@服务器地址」，每处都应换成自己的值。首次连接前，通过服务商控制台等可信渠道核对主机指纹。如果 SSH 端口是 2222，在每条 `ssh` 命令的 `ssh` 后加 `-p 2222`。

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
sudo apt install -y git ca-certificates curl xz-utils python3 build-essential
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
git rev-parse --short HEAD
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
git rev-parse --short HEAD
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

### Agent 提示词

**还没装 PAC？** 在已有的编程助手里使用以下提示词。能从本机 SSH 到云端时用 A。两台机器分别运行助手时，先用 B，再用 C。把 `pac@server.example.com` 换成真实的 SSH 目标。每段都可以单独复制。[已经连上了，试试第一条对话](#第一次使用-agent)。

#### A · 从本机完成两端部署

```text
请从当前电脑部署 PAC Community，并通过 SSH 连接我的云服务器。
SSH 目标为 pac@server.example.com
仓库地址为 https://github.com/WildWalnutTechnology/PAC.git
先读仓库的 README.zh-CN.md。把每一步标明为「云端」或「本机」。
先检查两端现状，已有目录先核对 origin、提交和未提交修改，不能覆盖或重置。
若已有 ACO、端口被占用、主机指纹变化或没有 SSH 权限，先说明情况再继续。

云端使用专用普通用户。检查至少 4 核 8 GB、磁盘空间、Git、编译工具、
Node.js 26.5.0 以上的 26.x 和 pnpm 12.26.0。缺少管理员权限时列出所需操作。
首次部署时把上述仓库克隆到云端 ~/PAC。在这里依次执行 pnpm install --frozen-lockfile、pnpm build、pnpm start。
只监听回环地址，保持服务运行，隐藏包含配对信息的输出。
在本机另行克隆同一提交，在 clients/desktop 运行 npm ci、npm run build、npm start。
在本机单独保持这条隧道，把末尾地址换成上面的 SSH 目标。
ssh -NT -o ExitOnForwardFailure=yes -L 127.0.0.1:13773:127.0.0.1:13773 pac@server.example.com

确认云端和本机都能从 http://127.0.0.1:13773/ 得到 HTTP 200。
让我本人在第二个 SSH 终端进入 ~/PAC 执行 pnpm pair，粘贴到 App 并连接。
不要代我读取或转发配对链接、私钥、密码或验证码，不要打开公网端口或购买服务。
配对后指导我在「文件 → 文稿」新建 pac-check，重连后确认它仍在。
汇报两端提交、构建结果、App 路径、隧道状态及未完成项。没有实测的内容不要写成通过。
```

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
| 隧道提示 `Address already in use` | 本机检查是否已有隧道，或按下面的多服务器示例换本地端口。不要直接终止未知进程 |
| 「无法连接」 | 先在云端、再在本机分别执行第 7 步的 HTTP 检查。云端失败先看 ACO。只有本机失败时检查终端 C |
| 链接失效或已使用 | 用同一云端用户重新运行 `pnpm pair`。已保存的条目选「重新配对」 |
| 提示连接到另一台服务器 | 停止配对，核实 SSH 目标和转发端口。确认主机确实已更换后再添加新条目 |

### 数据、更新和功能范围

- ACO 数据默认在服务器的 `~/.pac-community/`。CLI 凭据和容器数据卷需要另外管理。[备份、换端口、更新与故障排查](docs/operations.md)
- PAC App 通过本地 SSH 转发的 HTTP 和 WebSocket 访问工作区。无需 PAC 登录、官方中继、WebRTC、STUN 或 TURN。连接管理使用本机保存的独立会话。每个服务器应使用自己的专属系统用户。
- 本版包含桌面客户端、浏览器工作区、ACO 服务端、App SDK 和四款可选应用。未提供远程图形控制、OpenMausBot 服务、托管记忆推理、PAC Router、自动装机、云电脑购买和自动更新。配图包含官网工作区示例和社区版实拍，应用示例数据为虚构内容。

## 商用授权

PAC 原创部分允许个人项目、非商业教学和研究免费使用、修改及分享。企业内部业务、客户付费项目、商业集成、收费托管或转售，需要事先签订书面许可并支付约定的版权许可费。请联系 [support@pac.computer](mailto:support@pac.computer?subject=PAC%20commercial%20license)，说明用途和部署规模。

[社区许可](LICENSE)只适用于 PAC 原创部分。[第三方组件](THIRD_PARTY_NOTICES.md)保留各自授权。PAC 工作区基于 [T3 Code](https://github.com/pingdotgg/t3code) 的 [MIT 许可源码](t3/LICENSE)独立开发，属于非官方衍生项目，与 T3 Tools, Inc. 无隶属、维护或背书关系。
