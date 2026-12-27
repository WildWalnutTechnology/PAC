<p align="center">
  <strong>PAC · Personal Agent Computer</strong>　 · 　<a href="#开始部署">开始部署</a>　 · 　<a href="https://www.pac.computer/">官网</a>　 · 　<a href="README.en.md">English</a>　 · 　<a href="#商用授权">商用授权</a>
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

**先在云服务器构建 ACO，再在自己的电脑构建 PAC App。** 准备两台机器，各自在本机终端操作。初次配对成功后，重新连接只需要恢复 SSH 隧道并点击已保存的服务器。

| 位置 | 准备什么 | 运行什么 |
| --- | --- | --- |
| 云服务器 | **最低 4 核 CPU、8 GB 内存**。推荐 Ubuntu Server 24.04 LTS x86_64，建议预留 20 GB 可用空间，另留项目和备份空间 | Git、Node.js 26.5.0 或更高的 26.x、pnpm 12.26.0、SSH 服务。Docker 仅供可选应用使用 |
| 本地电脑 | 有图形界面的 macOS、Windows 或 Linux，需能 SSH 登录服务器 | Git、Node.js 26.x、npm、SSH 客户端。桌面端会下载 Electron 并构建当前系统和架构的应用 |

请为 ACO 使用专用的普通系统用户。**配对成功的设备可以用该用户的权限执行命令和访问文件。** 不要以 root 启动，不要向公网开放 13773 和 3774。若使用 4 核 8 GB 的主机，构建时请给编译进程留足内存，避免同时构建多个容器。

> **产品分析默认开启。** 首次连接后，PAC 通过美国的 PostHog 接收随机标识、功能事件、操作结果和版本等信息。事件不含聊天、文件内容或密钥。可在首次提示或「设置 → 数据与隐私 → 使用数据」关闭。希望首次连接就不发送数据，请在服务器把下方构建命令换成 `VITE_PAC_POSTHOG_TOKEN='' pnpm build`。[查看字段、网络信息和退出方式](shared/pac-analytics/README.md)

### 在服务器构建 ACO

先通过 SSH 登录。新机器按 [Ubuntu 安装指南](docs/ubuntu.md) 准备 Node.js、pnpm 和编译工具。以下命令均在服务器上执行。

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

看到 `Pairing URL` 后保持该进程运行。连接地址只监听服务器本机。希望关闭 SSH 窗口后任务也能持续运行，请按 [配置 systemd 用户服务](docs/ubuntu.md#3-首次启动与持久运行) 操作。启动时的配对链接有时效，等本地 App 准备好再申请新链接即可。

### 本地构建 PAC App

在自己的电脑另开终端。[桌面端](clients/desktop/README.md)使用独立的 npm 项目，只需安装这个目录里的依赖。

```sh
git clone https://github.com/WildWalnutTechnology/PAC.git
cd PAC/clients/desktop
npm ci
npm run build
npm start
```

打开后会看到「添加服务器」。构建产物在 `clients/desktop/dist/`。下次直接打开生成的 PAC Community 应用即可。如果两端在同一台机器，复用已有仓库，跳过下一节的 SSH 隧道。

### 手动添加服务器

1. **本机开隧道。** 再开一个本机终端，将 `user@server` 换成实际的 SSH 用户名和服务器地址。保持它运行。成功后通常没有输出。

   ```sh
   ssh -NT -o ExitOnForwardFailure=yes -L 127.0.0.1:13773:127.0.0.1:13773 user@server
   ```

2. **服务器发链接。** 使用运行 ACO 的同一个系统用户，在第二个 SSH 会话中执行以下命令。

   ```sh
   cd "$HOME/PAC"
   pnpm pair
   ```

3. **App 里连接。** 给服务器起一个名字，例如「工作室 Ubuntu」。在 5 分钟内粘贴 `Pair URL` 后以 `http://127.0.0.1:13773/pair#token=` 开头的完整链接，点击「连接并保存」。保留 `127.0.0.1`，SSH 会把它转发到服务器。链接只能使用一次，请勿转发、截图或提交到仓库。

4. **验证。** 打开「文件」，新建一个文件夹。回到「服务器」，点击刚保存的名称，确认文件夹仍在。下次打开 App 不需要 PAC 账号或重复配对。会话失效时重新运行 `pnpm pair`，选择「重新配对」。

<details>
<summary><strong>添加第二台机器，或用浏览器打开</strong></summary>

每台机器使用不同的本地端口。例如第二台服务器仍监听 13773，在本机用 23773 连接。

```sh
ssh -NT -o ExitOnForwardFailure=yes -L 127.0.0.1:23773:127.0.0.1:13773 user@second-server
```

在第二台服务器的 PAC 目录执行 `PAC_LOCAL_PORT=23773 pnpm pair`。回到 App 点击「添加服务器」并粘贴新链接。移除服务器只清除本机的连接信息和会话，服务器上的文件和任务保留。

也可以在本机浏览器打开一个新生成的完整链接。App 和浏览器的登录状态相互独立，各需一条链接。同机操作可省略 SSH 隧道。

</details>

### 数据、更新和功能范围

- ACO 数据默认在服务器的 `~/.pac-community/`。CLI 凭据和容器数据卷需要另外管理。[备份、换端口、更新与故障排查](docs/operations.md)
- PAC App 通过本地 SSH 转发的 HTTP 和 WebSocket 访问工作区。无需 PAC 登录、官方中继、WebRTC、STUN 或 TURN。连接管理使用本机保存的独立会话。每个服务器应使用自己的专属系统用户。
- 本版包含桌面客户端、浏览器工作区、ACO 服务端、App SDK 和四款可选应用。未提供远程图形控制、OpenMausBot 服务、托管记忆推理、PAC Router、自动装机、云电脑购买和自动更新。配图包含官网工作区示例和社区版实拍，应用示例数据为虚构内容。

## 商用授权

PAC 原创部分允许个人项目、非商业教学和研究免费使用、修改及分享。企业内部业务、客户付费项目、商业集成、收费托管或转售，需要事先签订书面许可并支付约定的版权许可费。请联系 [support@pac.computer](mailto:support@pac.computer?subject=PAC%20commercial%20license)，说明用途和部署规模。

[社区许可](LICENSE)只适用于 PAC 原创部分。[第三方组件](THIRD_PARTY_NOTICES.md)保留各自授权。PAC 工作区基于 [T3 Code](https://github.com/pingdotgg/t3code) 的 [MIT 许可源码](t3/LICENSE)独立开发，属于非官方衍生项目，与 T3 Tools, Inc. 无隶属、维护或背书关系。
