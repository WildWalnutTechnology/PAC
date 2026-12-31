# 自己维护 ACO

[返回中文指南](../README.zh-CN.md) · [English quick start](../README.md#deploy) · [应用和数据卷](../aco/apps/README.md)

## 先确认边界

- 用单独的普通系统用户运行。配对成功的 App 或浏览器获得对这台 ACO 的操作权限，包括终端和文件。请只配对自己信任的设备。
- 默认数据目录是运行账户的 `~/.pac-community/`。`workspace/` 是文件入口，`state/` 保存会话、设置和授权，`system/` 保存 Agent 状态。CLI 还可能把凭证写到自己的配置目录或系统钥匙串。不要提交这些数据。
- `PAC_DATA_DIR` 可以设为专用目录的绝对路径。更改后，启动和配对必须使用同一设置。不要指向现有的 PAC、T3 或其他应用数据目录。
- 安装依赖、查询工具或模型目录、用户启用的服务与外部资源仍可能联网。桌面天气只在设置城市后向 Open-Meteo 查询。产品分析单独遵守[统计设置](../shared/pac-analytics/README.md)。
- 九款可选应用使用 Docker，文件、终端和基础对话无需安装 Docker。请使用你控制的隔离环境。不要为了安装应用把生产环境的 Docker 套接字交给 Agent。

## 作为 Linux 用户服务运行

先完成[源码构建和一次配对](../README.zh-CN.md#开始部署)。以下示例假设源码位于 `~/PAC`，使用默认数据目录。以下命令均由运行 PAC 的普通用户执行。请先用 Ctrl+C 停止自己的前台测试进程，避免端口冲突。

```sh
cd "$HOME/PAC"
node -p 'process.execPath'
mkdir -p "$HOME/.config/systemd/user"
```

将下面的内容保存到 `~/.config/systemd/user/pac-community.service`。把 `/usr/local/bin/node` 替换为上一步实际输出的绝对路径。CLI 如果装在其他位置，也要把对应的目录加入 PATH。服务的标准输出会包含配对信息，这里关闭它，用第二个 SSH 终端单独申请配对链接。

```ini
[Unit]
Description=PAC Community
After=network.target

[Service]
Type=simple
WorkingDirectory=%h/PAC
Environment=PATH=%h/.local/pac-node26/bin:%h/.local/bin:/usr/local/bin:/usr/bin:/bin
Environment=PAC_PORT=13773
ExecStart=/usr/local/bin/node %h/PAC/tools/start.mjs
Restart=on-failure
RestartSec=5
StandardOutput=null
StandardError=journal
UMask=0077
NoNewPrivileges=yes

[Install]
WantedBy=default.target
```

```sh
systemctl --user daemon-reload
systemctl --user enable --now pac-community.service
systemctl --user status pac-community.service
pnpm pair
```

如果需要退出 SSH 后仍保持服务，请在允许持久用户会话的主机上使用 `loginctl enable-linger "$USER"`。该设置影响这个账户的全部用户服务，可能需要管理员权限。断开 SSH 会关闭本机到服务的隧道。下次访问请重新建立隧道。

## 使用桌面客户端

在本机独立构建 [PAC App](../clients/desktop/README.md)。每台主机选择不同的本地端口，连接前确认 SSH 指纹。服务器重装后环境标识会改变，App 会拒绝把旧会话交给另一台机器。核实地址后，移除旧条目，用新链接再次添加。更新客户端时，在本机仓库根目录运行 `git pull --ff-only`，进入 `clients/desktop`，关闭旧应用，依次执行 `npm ci`、`npm run build` 和 `npm start`。

## 调整端口

| 现象 | 处理 |
| --- | --- |
| 本机 13773 已占用 | 使用 `ssh -NT -o ExitOnForwardFailure=yes -L 127.0.0.1:23773:127.0.0.1:13773 user@server`，然后在服务器运行 `PAC_LOCAL_PORT=23773 pnpm pair` |
| 服务端 13773 已占用 | 在启动和配对时设置 `PAC_PORT=23773`，同时更新 SSH 隧道右侧目标端口。若本机仍用 13773，配对时同时设置 `PAC_LOCAL_PORT=13773` |
| 设备通道 3774 已占用 | 使用独立主机或虚拟机，避免与另一套 PAC 共用通道。无需将这个端口转发至公网 |
| 首次打开显示连接失败 | 保持服务和隧道运行，确认端口和数据目录一致。重新执行 `pnpm pair`，在 5 分钟内打开带完整片段的链接 |
| 看不到已登录的模型 | 检查 CLI 是否安装在运行 ACO 的系统用户下，检查服务的 PATH，使用该用户完成供应商登录后再刷新 |
| 应用无法安装 | 先检查 `docker info`、`docker buildx version`、可用磁盘和软件源。参见[手动构建](../aco/apps/README.md#手动构建) |

## 备份、更新与回退

1. 等运行中的任务结束，保存编辑。用 `systemctl --user stop pac-community.service` 停止服务，前台运行则按 Ctrl+C。另行停止使用中的应用容器并备份其卷。
2. 在仓库根目录记录 `git rev-parse HEAD`。在受保护的位置备份数据，下面示例适用默认目录。备份包含会话凭证，请限制访问并加密存放。
3. 在干净工作树更新源码，重建后重启。确认能打开原有会话和文件，再处理旧备份。

```sh
set -e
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

需要回退时，停止服务，保留当前数据和源码副本。将旧提交检出到单独目录，运行相同的安装和构建命令。把旧备份解压到空目录，用 `PAC_DATA_DIR` 指向其中的 `.pac-community` 目录试运行并配对。确认无误后再更新用户服务的路径。避免用旧程序直接打开已迁移的新数据库。应用卷和 CLI 配置需要分别恢复。

## 退出和卸载

在工作区的「设置 → 通用」退出当前会话。在桌面客户端的「我的服务器」还可以移除本机保存的连接。若要同时撤销服务器端的当前会话，请先联网退出，再移除。关闭隧道不会撤销会话。停用服务可执行 `systemctl --user disable --now pac-community.service`。删除你创建的用户单元后运行 `systemctl --user daemon-reload`。如果曾为本项目单独开启 linger，确认其他用户服务不需要后再关闭。源码、用户数据、CLI 登录和 Docker 卷分开管理，卸载服务会保留它们。
