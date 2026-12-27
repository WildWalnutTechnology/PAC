# 在 Debian 或 Ubuntu 上准备 ACO

以下命令适用于 Debian 13 和 [Ubuntu Server 24.04 LTS](https://ubuntu.com/about/release-cycle)，假设使用 x86_64、Bash 和可用的 SSH 连接。Debian 13 上已实测前两节的构建依赖和 Node.js 安装。最低配置为 4 核 CPU 和 8 GB 内存。编译时请先停下自己的重负载任务，预留约 20 GB 可用磁盘，另外为项目、容器和备份留空间。

## 1. 安装系统依赖

管理员在服务器上安装工具。如果还没有独立用户，可以执行 `sudo adduser pac`，给该用户配置好 SSH 登录。后续使用这个普通用户，示例为 `pac`。SSH 服务器已配置时请沿用现有设置。

```sh
sudo apt update
sudo apt install -y git ca-certificates curl xz-utils python3 build-essential openssh-server
```

只需要允许受信任的 SSH 连接。不要开放 13773 和 3774。请使用专用服务器或虚拟机。能打开工作区的人可以通过终端读取和修改该系统用户能够访问的文件。

## 2. 安装 Node.js 和 pnpm

下列命令从 [Node.js 官方发行目录](https://nodejs.org/dist/latest-v26.x/) 选取当前 26.x 的 Linux x64 版本，验证 SHA-256 后将它安装在个人目录中。需要 Node.js 26.5.0 或更新的 26.x 版本。[Ubuntu 24.04 的默认 nodejs 包](https://packages.ubuntu.com/noble/nodejs) 版本较旧。已有正确版本时可直接检查版本并安装 pnpm。

```bash
(
  set -eu
  test "$(id -u)" -ne 0
  test "$(uname -m)" = x86_64
  work=$(mktemp -d)
  cd "$work"
  base=https://nodejs.org/dist/latest-v26.x
  curl -fsSLO "$base/SHASUMS256.txt"
  archive=$(awk '$2 ~ /^node-v26\.[0-9]+\.[0-9]+-linux-x64\.tar\.xz$/ {print $2;exit}' SHASUMS256.txt)
  test -n "$archive"
  curl -fsSLO "$base/$archive"
  awk -v file="$archive" '$2 == file' SHASUMS256.txt | sha256sum -c -
  mkdir -p "$HOME/.local"
  tar -xJf "$archive" -C "$HOME/.local"
  ln -sfnT "$HOME/.local/${archive%.tar.xz}" "$HOME/.local/pac-node26"
  rm -- "$archive" SHASUMS256.txt
  cd "$HOME" && rmdir "$work"
) &&
export PATH="$HOME/.local/pac-node26/bin:$PATH" &&
{ grep -qxF 'export PATH="$HOME/.local/pac-node26/bin:$PATH"' "$HOME/.profile" 2>/dev/null ||
  echo 'export PATH="$HOME/.local/pac-node26/bin:$PATH"' >> "$HOME/.profile"; }
node --version
npm install -g pnpm@12.26.0
pnpm --version
```

看到 Node.js 26.x 和 pnpm 12.26.0 后，按 [README 的服务器构建步骤](../README.zh-CN.md#开始部署) 继续。首次部署时，在同一个终端完成构建和配置。若新 SSH 会话找不到 Node，请先运行 `export PATH="$HOME/.local/pac-node26/bin:$PATH"`。

## 3. 首次启动与持久运行

临时试用可在 `~/PAC` 运行 `pnpm start`，让该 SSH 终端保持打开。改用下方服务前，先按 Ctrl+C 停止这个前台进程。

如果要让服务器在关掉笔记本后继续工作，请在构建成功后、以运行 ACO 的普通用户通过 SSH 登录执行以下命令。它会创建一个 systemd 用户服务，默认目录是 `~/PAC`。先确认 `systemctl --user` 可用。若已有同名服务，请按[维护说明](operations.md)更新，不要重复安装。

```bash
cd "$HOME/PAC"
(
  set -eu
  test "$(id -u)" -ne 0
  test -f aco/server/dist/bin.mjs
  node_bin=$(node -p 'process.execPath')
  unit="$HOME/.config/systemd/user/pac-community.service"
  mkdir -p "$(dirname "$unit")"
  set -C
  cat > "$unit" <<UNIT
[Unit]
Description=PAC Community
After=network.target

[Service]
Type=simple
WorkingDirectory=%h/PAC
Environment="PATH=$(dirname "$node_bin"):%h/.local/bin:/usr/local/bin:/usr/bin:/bin"
ExecStart="$node_bin" "%h/PAC/tools/start.mjs"
Restart=on-failure
RestartSec=5
StandardOutput=null
StandardError=journal
UMask=0077
NoNewPrivileges=yes

[Install]
WantedBy=default.target
UNIT
  systemctl --user daemon-reload
  systemctl --user enable --now pac-community.service
  systemctl --user is-active pac-community.service
)
loginctl enable-linger "$USER"
```

最后一条命令让该用户的服务在注销后继续运行，可能需要管理员协助。看到 `active` 后，回到[本地 App 步骤](../README.zh-CN.md#本地构建-pac-app)。断开 SSH 隧道后，本机暂时无法访问，服务器上的进程仍可继续。服务器重启、任务等待授权、模型额度耗尽等情形仍可能中断任务。

遇到问题请先检查 `systemctl --user status pac-community.service` 和 `journalctl --user -u pac-community.service -n 50`。不要公开完整日志。更换 Node.js 安装位置时，同步更新单元中的 ExecStart 和 PATH，然后重新加载和重启服务。
