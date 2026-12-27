# PAC Community 桌面客户端

这台电脑运行 PAC App，服务器运行 [ACO](../../README.zh-CN.md#开始部署)。桌面客户端通过本地 SSH 隧道打开服务器上的 PAC 工作区。桌面列表、一次性配对和重连均无需注册 PAC 账户。

## 在本地构建

在带图形桌面的电脑安装 Git、Node.js 26.5 或更高的 26.x 版本及随附的 npm，在完整仓库中运行以下命令。首次构建需要从 npm 和 GitHub 下载 Electron 及打包工具。

```sh
cd PAC/clients/desktop
npm ci
npm run build
npm start
```

本机无需安装 ACO、模型 CLI 或 Docker。构建结果在 `dist/PAC Community-<平台>-<架构>/`。在 macOS 可以直接打开其中的 `PAC Community.app`。macOS 构建使用系统自带的 codesign 做本地临时签名，无需开发者证书，未经过商业签名和公证。此版已在 Apple 芯片的 Mac 和 Debian 13 x86_64 上验证。Windows 构建与启动仍待实测。需要分步引导时，可直接复制[本地构建提示词](../../README.zh-CN.md#agent-提示词)。

## 添加与切换

1. 在本机另开终端，把 `user@server` 换成 SSH 用户名和服务器地址，确认主机指纹并保持隧道运行。如果 ACO 就在本机，可略过这一步。
   ```sh
   ssh -NT -o ExitOnForwardFailure=yes -L 127.0.0.1:13773:127.0.0.1:13773 user@server
   ```
2. 通过第二个终端登录服务器。进入 PAC 目录，以启动 ACO 的系统用户运行 `pnpm pair`。
3. 在 PAC App 的「添加服务器」页面填一个名称，粘贴以 `http://127.0.0.1:13773/pair#token=` 开头的完整链接。五分钟内点击「连接并保存」。链接只能用一次，请勿分享。
4. 返回列表请点击窗口左上角「服务器」。再次连接时先恢复 SSH 隧道，点击列表中的名称。会话已过期时选择「重新配对」，申请新链接后再次粘贴。更换主机后如提示服务器不匹配，请先核实 SSH 目标，再选择添加新服务器。
5. 多台主机各选一个本地端口。例如第二台主机使用以下两条命令。服务器端口仍是 13773。

   本机终端
   ```sh
   ssh -NT -o ExitOnForwardFailure=yes -L 127.0.0.1:23773:127.0.0.1:13773 user@second-server
   ```

   第二台服务器的 PAC 目录
   ```sh
   PAC_LOCAL_PORT=23773 pnpm pair
   ```

## 数据与权限

每个连接使用独立的 Chromium 存储分区。服务器列表只保留显示名称、本地端口、设备标识和环境标识。应用不会保存配对链接或 SSH 私钥。工作区会在本机保存会话 Cookie 和站点数据。连接后，浏览器工作区可以通过 ACO 以服务器用户的权限操作文件、运行命令。请只连接自己信任的服务器，使用专用的普通系统用户。

在列表点击对应条目的 × 并确认，可清除此设备上该连接的记录、会话和站点数据。此操作不会删除服务器上的项目，也不会管理 SSH 进程或撤销其他设备的授权。关闭隧道请返回对应终端并按 Ctrl+C。

首次连接时沿用 ACO 网页端的[产品分析设置](../../shared/pac-analytics/README.md)。默认启用，可在工作区内关闭。每个连接分区独立保存偏好，移除连接时会一并清除。
