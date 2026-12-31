# 在自己的服务器上运行 PAC 应用

[返回部署指南](../../README.zh-CN.md#开始部署) · [App SDK](../app-sdk/README.md)

先启动 ACO 服务端，完成 PAC App 配对。用文件、会话和终端不需要 Docker。要在 PAC 桌面内使用以下应用，运行 ACO 的专用用户需要能访问自己管理的 Docker Engine，且 Docker 支持 BuildKit 和具名构建上下文。不要将 Docker 套接字暴露到网络。请在隔离的主机或虚拟机上部署，避免使用能管理生产容器的账户。

| 应用 | 在同一个窗口里和 Agent 一起做什么 | 数据与访问 |
| --- | --- | --- |
| [日历](calendar/README.md) | 安排日程，处理时间冲突 | 数据卷中的日程记录 |
| [PAC Docs](docs/README.md) | 写作、协作、批注和版本恢复 | 默认不挂载宿主机的文档文件夹 |
| [PAC Sheets](sheets/README.md) | 编辑工作簿，使用公式、图表和数据透视表 | 导入外部数据的公式需要容器出站联网 |
| [PAC Board](board/README.md) | 绘制白板、流程图、思维导图 | 与 Docs 共用[思维笔记源码](mindmap/README.md)，分别保存数据 |
| [PAC Design](paper/) | 编辑页面、组件、布局和 SVG 路径 | 使用本地画布与项目数据，外部生成服务需独立配置 |
| [PAC Art](art/) | 整理参考图，生成和编辑图像，导出画布 | 需要可用的图像工具才能生成新图 |
| [PAC PPT](slides/) | 编辑演示文稿、放映、保存 PPTX 和导出 PDF | 构建时使用 Rust、WebAssembly 和字体工具，容器内使用 LibreOffice |
| [Everything](everything/) | 在「文件」中搜索授权目录和共享文件夹，不单独显示桌面图标 | 使用 Wine 和原生窗口组件，构建时校验上游安装包 |
| [VLC](vlc/) | 打开音视频文件、播放列表或网络流 | 需要原生窗口组件，网络流会连接到指定来源 |

## 从应用中心安装

1. 确认 ACO 服务端使用的账户可以执行 `docker info` 和 `docker buildx version`。
2. 进入 PAC 桌面的应用中心，选择应用并安装。首次使用时，ACO 查找本机的 `localhost/pac-community/` 标签。如果镜像缺失，ACO 使用对应目录里的 Dockerfile 构建。保留整个源码仓库，包含 SDK、mindmap 与 native-window。
3. 打开应用并新建一条记录。关闭窗口、重新打开，确认数据仍在。更换主机前，单独备份和验证各应用的数据卷。仅备份 ACO 的数据库无法恢复容器数据。

构建需要访问基础镜像和软件包源，例如 Docker Hub、npm、npmmirror 和 SheetJS。镜像保存在部署者的 Docker 主机上。主机、磁盘、带宽及第三方服务由部署者自行承担。托管版的公网分享、域名、跨账户协作和 Bot 提醒需要额外服务，本版不提供这些服务。应用内点击外部链接、加载外部资源、使用嵌入内容或外部数据公式可能联系对应网站。Docs 的词典只查询文档内词条，PlantUML 代码保留为文本。

## 手动构建

以下可选命令在仓库根目录执行。命令直接读取应用清单里的版本标签。可以只构建需要的应用。

```sh
set -e
for app in calendar sheets board docs paper art slides everything vlc; do
  dir="aco/apps/$app"
  image=$(node -p "require('./$dir/pac-app.json').runtime.image")
  docker build --build-context sdk=aco/app-sdk \
    --build-context pac-window=aco/apps/native-window \
    --build-context pac-mindmap=aco/apps/mindmap \
    -t "$image" "$dir"
  docker image inspect "$image" --format '{{.Id}}'
done
```

修改源码后，如果清单版本未变，需手动重新构建镜像，已有容器仍沿用原镜像。备份数据后再替换容器。不要把应用的内部端口直接开放给公网。应用信任 ACO 网关写入的访问者信息，独立访问应用端口会绕过这层身份验证。

## 在本机验证源码

以下以日历、表格、画板和文档为例。它们各自使用 npm 和自己的锁文件。以下命令无需访问 Docker。测试会在回环地址启动临时服务，并创建独立数据目录。

```sh
set -e
node --test aco/app-sdk/test/*.test.js
for app in calendar sheets board docs; do
  npm --prefix "aco/apps/$app" ci --no-audit --no-fund
  npm --prefix "aco/apps/$app" run build --if-present
done
node --test aco/apps/calendar/test/*.test.js
node --test --test-concurrency=1 \
  --test-name-pattern='^(HTTP\+MCP 集成|doc\.create \+ doc\.read|MCP: tools list|healthz, seeded workbook)' \
  aco/apps/board/test/board.test.js aco/apps/docs/test/docs.test.js aco/apps/sheets/test/sheets.test.js
```

## 第三方许可

PAC Board 和 PAC Docs 包含修改过的 Drawnix 组件。© 2024 Drawnix。[Board 的 MIT 许可](board/vendor/LICENSE) · [Docs 的 MIT 许可](docs/vendor/LICENSE)。其他依赖保留各自许可，详见[第三方声明](../../THIRD_PARTY_NOTICES.md)。PAC 原创部分适用仓库根目录的[许可条款](../../LICENSE)。
