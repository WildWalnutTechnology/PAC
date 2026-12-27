# 画板（pac.board）

> 以下是应用接口与开发说明。使用自部署版时，先阅读[本地安装、访问边界和可用功能](../README.md)。

PAC 自研的画板应用：白板、流程图、思维导图。界面基于 [drawnix](https://github.com/plait-board/drawnix)（源码 vendor 在 `vendor/`，上游 commit `b138ff867943ddff6c4c79560e10ab6ee3b5600e`，MIT）。一个容器同时提供网页界面和给 Agent 用的 MCP 端点，改的是同一份数据：Agent 用工具画了一个流程图，你打开的画板窗口马上跟着变。

## 里面有什么

| 路径            | 做什么                                                                                              |
| --------------- | --------------------------------------------------------------------------------------------------- |
| `/`             | 网页界面：白板（图形、箭头、手绘、思维导图、文字），左侧是 PAC 画板列表（搜索、新建、缩略图、行内重命名/删除、可收起）                  |
| `/api/boards`   | 界面用的接口：列出、新建、读取、整板保存（带 `expectedVersion`）、重命名、删除；`GET api/boards/:id/thumb.svg` 是给侧栏用的服务端渲染缩略图（ETag=版本号）                        |
| `/api/events`   | SSE。数据一变就推送；带 `?board=<id>` 表示这个窗口开着哪块板，导出时会找它帮忙用 Plait 渲染            |
| `/healthz`      | 健康检查                                                                                            |
| `/mcp`          | MCP 端点：`board.list`、`board.create`、`board.read`、`board.rename`、`board.delete`、`board.apply`、`shape.add`、`arrow.add`、`flow.add`、`mindmap.add`、`board.export` |

- **数据**：每块画板是数据卷 `/data/boards/` 下的一个 JSON 文件：标题、Plait 元素数组、整数版本号。视口（缩放平移）是每个浏览者自己的，存在浏览器 localStorage 里。
- **版本号**：所有写入都带预期版本号。不一致时界面收到 409、工具收到 `version_conflict`，里面有最新版本和最新内容。界面在 409 后做元素级三方合并（普通导图会继续按主题 ID 和属性合并，同一字段冲突时本地优先），再重试。
- **一次提交**：`board.apply` 把多步操作（add/update/delete/move/addChild/moveTopic）作为一次修改提交，要么全成功，要么都不生效。
- **导图节点可单独编辑**：`update {id, patch}`（patch 里给 `text` 直接改节点文字）、`delete {id}` 都能定位到导图里的嵌套节点；`addChild {parentId, text | outline, index?}` 往根或任意子节点下加新分支。`board.read` 的导图大纲每个节点都带 `(id: …)`，拿它当 target 用。
- **Agent 画图**：`flow.add` 给节点和边做分层自动布局并生成绑定箭头（元素移动箭头跟着走）；`mindmap.add` 吃 markdown（`#` 标题 + 缩进 `-` 列表）或嵌套 outline；`arrow.add` 在两个元素间画绑定连线。服务端建的文字先按 Plait 每种图形的文字区估算尺寸（菱形/平行四边形/三角形只给一半宽，椭圆/六边形给 3/4），标 `pacAutosize`；界面打开时用 Plait 的测量按同一比例重新定宽高再存回，不会看到被裁掉或溢出的字。导出图里的箭头画成显式多边形（不依赖 SVG marker），方向和端点都对着实际连线。
- **导出**：普通白板的 `board.export` 优先让开着这块板的窗口用 Plait 自己的 `toImage`/`toSvgData` 渲染（最像界面，15 秒超时）；没窗口时服务端用内置的近似 SVG 渲染再经 resvg 出 PNG，镜像里装了 Noto CJK 字体保证中文正常。
- **定位**：窗口地址带 `?target=<画板 ID>`（或 `pac_target`）时直接打开那块，对应 `pac_app_open` 的对象 ID。

## 思维笔记

侧栏「＋ 思维导图」可直接新建，旁边的导入按钮可预览 XMind、FreeMind、OPML 和文本大纲。普通旧图和混合画板从「思维笔记」选择要编辑的导图。导图与大纲共用节点 ID，支持批量编辑、关联线、查找替换、分支聚焦、评论和协作者定位。详见[操作和兼容说明](../mindmap/README.md)。主题讨论走 `/api/boards/:id/mind-comments`，单独计版本，删除画板时一并清理。

- `board.create` 的 `markdown` 和 `mindmap.add` 支持标题、缩进列表、完成标记和描述。`mindmap.add` 还支持嵌套 `outline`。两者可设 `layout`、`theme`、`shape`、`line` 和默认 `view`（`map` 或 `outline`）。
- `board.list` 可传 `query` 搜索画板名、主题标题和描述。每块画板最多返回一个主题命中，`match` 里有 `rootId` 和 `topicId`，`link` 指向命中的主题。
- 给 `board.read` 传 `"mindmap":{"depth":1}` 仅读中心和一级分支，再用 `"mindmap":{"topicId":"主题 ID"}` 读取指定分支。返回的 `mindLink` 可直达该主题。图片只返回尺寸，受深度限制收起的节点带 `childCount`。
- `board.read` 获取版本和主题 ID 后，给 `board.apply` 传 `expectedVersion` 和 `ops`。用 `{"op":"moveTopic","id":"子主题 ID","parentId":"新父主题 ID","index":0}` 移动整个分支。用 `{"op":"update","id":"主题 ID","patch":{"note":{"done":true,"description":"已验收"}}}` 局部修改，保留其他资料。
- `board.apply` 的 `{"op":"relate","id":"来源主题 ID","targetId":"目标主题 ID","label":"依赖","line":"dashed","arrow":"end"}` 创建或更新同一张图内的关联线。删除时传 `{"op":"unrelate","id":"来源主题 ID","targetId":"目标主题 ID"}`。读取分支的 `mindmap.relations` 只包含本次返回范围内的关联。
- `board.export` 传导图根节点的 `elementId` 可单独导出 PNG、SVG、XMind（`xmind`，返回 `base64` 和 `mimeType`）、FreeMind（`mm`）、OPML（`opml`）或 Markdown（`md`）。省略它时图片会包含整块画板，导图文件需要画板中仅有一张导图。单图图片使用与编辑器共用的布局和绘图代码，服务端按安装的字体估算文字尺寸。
- 主题链接使用 `<boardId>#mind-<rootId>.<topicId>` 作为目标。拼到 URL 时需编码整个目标值。
- 嵌入 PAC 桌面时，导图多选通过现有选区接口传递主题 ID 集合，最多 50 项。超过上限只报告数量，不截取部分 ID。输入框内的草稿不随选区传递。

## 本地运行

```sh
cd aco/apps/board
npm install
npm run build        # 先构建界面（vite 产物在 dist/）
PAC_LISTEN_HOST=127.0.0.1 PAC_DATA_DIR="$(mktemp -d)" PORT=3828 node src/server/server.js   # http://localhost:3828
npm test
```

开发时也可以 `npm run dev`（vite，代理到 `127.0.0.1:38916` 的服务端）。

## 镜像

在仓库根目录：

```sh
docker build --build-context sdk=aco/app-sdk --build-context pac-mindmap=aco/apps/mindmap -t pac/board:dev aco/apps/board
docker run --rm -p 127.0.0.1:3829:8080 -v pac-board-data:/data pac/board:dev
```

清单在 `pac-app.json`，格式见 `shared/pac-contracts` 的 `AppManifest`。

## vendor/

`vendor/drawnix`、`vendor/react-board`、`vendor/react-text` 是从 drawnix 仓库复制的 `src/`（删掉了 spec 文件）。用 vite/tsconfig 别名 `@drawnix/drawnix`、`@plait-board/react-board`、`@plait-board/react-text` 接进来，PAC 的逻辑都放在 `src/` 里，vendor 里只做了必要的小改动（见 git 历史）。

## 对 vendor 的改动

更新上游时请保留 PAC 的品牌文案、导出文件名与触屏交互。手机布局和画板列表位于 `src/client/`。

- `vendor/drawnix/src/i18n/translations/{en,zh,ar,ru,vi}.ts`：`tutorial.title` 改为 `PAC Board`；`tutorial.dataDescription` 改为「画板保存在你的 PAC 云电脑上」的各语言说法；`dialog.mermaid.title`、`dialog.mermaid.otherTypes`（zh）、`extraTools.mermaidToDrawnix`、`extraTools.markdownToDrawnix` 里的 Drawnix 字样改为 PAC Board（键名没动）。
- `vendor/drawnix/src/utils/image.ts`：导出文件名前缀 `drawnix-` → `pac-board-`。
- `vendor/drawnix/src/components/` 里的工具栏和子菜单支持触屏。`vendor/react-board/src/` 处理双指平移缩放、旋转屏幕后选框定位，以及文本编辑焦点。更新后应检查双指手势不会插入文字或笔迹，并在软键盘弹起时验证横竖屏切换。
