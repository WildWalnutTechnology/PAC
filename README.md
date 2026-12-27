<p align="center">
  <a href="https://www.pac.computer"><img src="clients/web/public/pac-icons/icon-192x192.png" alt="PAC" width="76" height="76"></a>
</p>

<h1 align="center">PAC · Personal Agent Computer</h1>

<h3 align="center">一台为你和 AI 共同打造的云电脑</h3>

<p align="center">
  在自己的服务器上运行 Claude Code 或 Codex。关掉笔记本，任务留在服务器上。<br>
  再次打开浏览器，接着看文件、改代码、检查运行结果。
</p>

<p align="center">
  <a href="#开始部署">开始部署</a> · <a href="aco/apps/README.md">安装应用</a> · <a href="https://www.pac.computer">官网</a> · <a href="README.en.md">English</a> · <a href="#商用授权">商用授权</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/desktop-dark.png">
  <img alt="自部署的 PAC 桌面，运行在浏览器中" src="docs/desktop.png" width="100%">
</picture>

**自部署预览版**包含 ACO（AgentCloudOS）服务端和 PAC App 网页端。适合一个人在自己的电脑或 Linux 主机上使用，无需 PAC 账户、云电脑订阅或 PAC Node 安装码。PAC 原创部分[非商用免费，商用须先取得付费授权](LICENSE)。

> **产品分析默认开启。** 新浏览器首次连接后，PAC 通过美国的 PostHog 收集随机浏览器标识、功能使用事件和操作结果。首屏可直接关闭，也可在「设置 → 数据与隐私 → 使用数据」中关闭。希望首次运行就不发送数据，构建时使用 `VITE_PAC_POSTHOG_TOKEN='' pnpm build`。[查看字段和退出方式](shared/pac-analytics/README.md)

## 从一个项目开始

**把任务留在服务器上。** 在工作区打开项目，让 Agent 检查失败的测试。你可以在终端复现问题，查看改动，决定是否接受下一步操作。任务能否持续运行取决于 ACO 服务、主机、所用 CLI 和模型账户的状态。

**你和 Agent 使用同一份文件。** 先在「文件」里上传一份 CSV，再让 Agent 在项目里写个脚本，按月汇总，生成一份新表。要自己接着编辑，可以在[应用中心](aco/apps/README.md)本地构建 PAC Sheets。还可以安装 PAC Docs、PAC Board 和日历。

**使用自己的模型和工具。** 给运行 ACO 的系统用户安装并登录所选 CLI，再到「设置 Agent」确认可用。可在同一个项目中使用不同的工具。先用不含敏感信息的测试文件试跑，完成授权前请看清 Agent 请求的操作。

## 开始部署

### 1. 选一台主机

推荐使用独立的 Linux x86_64 主机或虚拟机。也可以先在 Mac 上试用。请准备 Git、Node.js 26（26.5.0 或更高的 26.x 版本）和 pnpm 12.26.0。需要编译原生依赖时还要有 Python 3、make 和 C++ 编译器。仅使用工作区、终端和文件无需 Docker。

使用专用的普通系统用户，避免带入生产凭证。**连接的浏览器可以让 ACO 以该用户的权限执行命令。** 工作目录不能限制终端或 Agent 访问此用户可读的其他路径。不要以 root 启动，不要把服务端口暴露到公网。

### 2. 在主机上构建

```sh
node --version
npm install --global pnpm@12.26.0
git clone https://github.com/WildWalnutTechnology/PAC.git
cd PAC
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

已有对应版本的 pnpm 可跳过全局安装。初次构建会下载依赖并编译网页和服务端。保留源码目录和依赖。服务默认只监听本机，网页使用 `127.0.0.1:13773`，设备通道使用 `127.0.0.1:3774`。本机试用可以直接打开终端输出的完整配对链接。

### 3. 从另一台电脑打开

在自己的电脑上另开一个终端，将 `user@server` 换成服务器的 SSH 用户和地址，保持隧道运行。

```sh
ssh -NT -o ExitOnForwardFailure=yes -L 127.0.0.1:13773:127.0.0.1:13773 user@server
```

在服务器的第二个终端里，用同一个系统用户进入仓库并申请一次性链接。

```sh
cd PAC
pnpm pair
```

在本机浏览器打开输出的 **完整链接**，5 分钟内使用。不要把链接、二维码或服务日志发到聊天、截图或工单里。看到「你的电脑已就绪」后选「进入桌面」。打开「文件」，新建一个文件夹并刷新，确认数据仍在。需要新的浏览器会话时再运行一次 `pnpm pair`。

### 4. 让它持续运行

前台进程随终端退出而停止。需要关掉笔记本后继续运行时，按[长期部署指南](docs/operations.md)配置 Linux 用户服务，再使用 SSH 隧道和 `pnpm pair` 连接。指南也介绍修改端口、更新、备份、回退和卸载。

## 哪些由你管理

| 能力 | 自部署版 |
| --- | --- |
| 计算、存储和网络 | 使用你的主机，由你负责可用性、备份、流量及相关费用 |
| CLI 和模型 | 使用你授权的工具与账户，第三方订阅或 API 用量由你承担 |
| 浏览器访问 | 通过 SSH 隧道和一次性配对连接，不加入 PAC App 的托管云电脑列表 |
| 日历、文档、表格和画板 | 可选，使用自己的 Docker 环境从[本地源码](aco/apps/README.md)构建 |
| 托管功能 | 不提供 PAC Router 额度、云电脑购买与计费、托管记忆推理、官方中继、专属域名、托管应用下载或自动更新 |
| 独立组件 | 未打包原生客户端、OpenMausBot 服务、完整远程图形桌面或自动装机镜像，部分相关入口需额外组件 |
| 网络与统计 | 不要求离线运行。依赖安装、工具目录、模型、外部链接和自选服务可能访问第三方。默认产品分析可关闭 |

## 商用授权

你可以免费学习、修改、部署和分享 PAC 原创代码，用于个人项目、非商业研究与教学。企业内部业务使用、收费托管、付费客户项目、转售或集成进商业产品，需要事先签订商业许可并支付约定的版权许可费。请联系 [support@pac.computer](mailto:support@pac.computer?subject=PAC%20commercial%20license)，简述用途、部署规模和是否面向客户。

本项目以源码公开形式发布。[许可原文](LICENSE)仅适用于 PAC 自有部分。上游代码和第三方素材保留各自授予的权利，详见[第三方声明](THIRD_PARTY_NOTICES.md)。

PAC 的工作区基于 [T3 Code](https://github.com/pingdotgg/t3code) 的 [MIT 许可源码](t3/LICENSE)独立开发，属于非官方衍生项目，与 T3 Tools, Inc. 无隶属、维护或背书关系。感谢 Drawnix 和所有参与的开源项目。
