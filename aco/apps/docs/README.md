# PAC Docs（pac.docs）

> 以下是应用接口与开发说明。使用自部署版时，先阅读[本地安装、访问边界和可用功能](../README.md)。

PAC 自研的云文档应用，左侧是文档导航和本页目录，中间是带封面、图标和标题的块编辑器，右侧显示评论卡片；多人实时协同（彩色光标、在线头像）；评论、历史版本、Word/Markdown 导入导出；Agent 通过 MCP 按内容块读写、加评论、查历史。

技术栈：Tiptap 3 + Yjs（Hocuspocus），React + Vite 构建界面，服务端是 Node ESM。一个容器同时提供界面、REST、WebSocket 协同和 MCP 端点。

对应方案 06 章 6.11。

| 路径          | 做什么                                                                  |
| ------------- | ----------------------------------------------------------------------- |
| `/`           | 网页界面（构建产物 `dist/`）。`?target=<文档ID>` 或 `?doc=<id>` 可带 `#block-<块id>`、`#comment-<讨论id>` |
| `/api/docs`   | 界面接口：文档树、新建、改名/移动/图标/封面/收藏/宽版（PATCH，字段传 null 清除）、彻底删除（DELETE） |
| `/api/docs/:id/trash` `/restore` | 移到回收站（连同子文档）/ 从回收站恢复（原父文档不在了就放回根目录） |
| `/api/trash`  | 回收站列表（只列被直接删除的那一层，带子文档数）                         |
| `/api/docs/:id/duplicate` | 创建副本（内容、图标、封面跟着走，评论不跟，块 id 重新分配）     |
| `/api/docs/:id/visit` `/like` | 记一次打开（主页"最近访问"）/ 点赞 `{liked}`                 |
| `/api/docs/:id/outline` | 标题大纲                                                        |
| `/api/docs/:id/backlinks` | 双向链接：引用了这篇的文档（不含自己和回收站）及引用所在的块         |
| `/api/docs/:id/comments` | 列出或新建公开讨论。对单条讨论可执行 `reply`、`react`、`resolve`、`remove` |
| `/api/docs/:id/comments/images/:name` | 读取文档当前公开讨论引用的图片，每次校验权限 |
| `/api/docs/:id/blocks/:blockId` | GET 返回源块、版本和当前用户权限。PUT 用 `expectedBlockRevision` 核对源块后写回 |
| `/api/tasks/mine` | 跨文档列出分配给当前用户的任务，包含可编辑状态和个人提醒时间 |
| `/api/docs/:id/tasks/:taskId` | PUT 更新本人负责的任务，要求有编辑权限并提供 `done` 和 `expectedRevision` |
| `/api/docs/:id/tasks/:taskId/reminder` | PUT 设置、修改或取消个人提醒，传入 `at`、`previous` 和 `expectedRevision` |
| `/api/docs/:id/history` | 版本列表（GET）、手动保存版本（POST `{name?}`）                   |
| `/api/docs/:id/history/:seq` | 某版本内容（只读预览）                                     |
| `/api/docs/:id/history/:seq/restore` | 恢复到该版本                                    |
| `/api/docs/:id/diff?against=current|<seq>` | 与最近版本的块级差异                    |
| `/api/docs/:id/export?format=markdown|docx` | 导出 Markdown / Word                          |
| `/api/import?format=md|docx&parentId=&title=` | 原始 body 导入成新文档                  |
| `/api/search` | 全文搜索（内存索引，随写自动刷新）                                       |
| `/api/assets` | 图片、附件上传（≤10MB，音视频 ≤50MB，GET 支持 Range，`?name=` 带原文件名，存 `/data/assets/<sha256>.<ext>`，GET 禁止缓存、沙箱 CSP，访客须有权读取引用该附件的文档，`?download=<名>` 作为附件下载） |
| `/api/events` | `tree` 刷新文档树，`agent-edit` 仅发送给能读该文档的用户。`inbox` 和 `tasks` 只提醒对应账号重新获取列表 |
| `/api/me`     | 当前访问者（`x-pac-visitor`，本地开发回落"访客"）                        |
| `/collab`     | WebSocket，Hocuspocus 协同                                               |
| `/healthz`    | 健康检查                                                                |
| `/mcp`        | MCP 端点                                                                |

## Markdown 下载与复制

下载和复制全文时，文档标题作为一级标题，同名的首个一级标题只保留一次。选区只导出所选内容。高亮块转成带原表情的引用，表格按中英文宽度排版。镜像、历史记录和 MCP 的 `doc.export` 仍使用正文和 PAC 扩展语法，便于重新编辑。

## 正文的复制与粘贴

`src/shared/clipboard.js` 统一整理剪贴板内容，`src/client/clipboard.ts` 接到编辑器上（快捷键、块菜单、图片工具条）。

- 复制出去的 HTML 用行内样式，不带块 id、评论、修订标记和相对地址；纯文本从同一份 HTML 得到，一段一行，表格按制表符分列。图片内嵌成 `data:`（一次最多 30 张，长边缩到 1600）。
- 应用窗口的地址含会话，**任何复制路径都不能用 `location` 或 `document.baseURI` 拼链接**。文档链接统一走 `documentLinks.ts`。
- `data-pac-*` 属性记录原样，粘回同一台电脑时还原，粘到别的电脑时重新上传图片。
- 写剪贴板先同步 `execCommand`，再退到异步接口：窗口是跨源 iframe，http 访问时没有异步接口，等待请求之后也会丢失点击授权。

## Agent 插入图片

图片已存成文件时，Agent 调 `asset.upload` 只传 `path`（须在用户主目录内），再用 `block.insert` 写入返回的 markdown。应用容器读不到用户文件，由 ACO 核对权限、按文件内容认出 PNG、JPEG、GIF、WebP 后转来，上限 10 MB。没有文件时才传 `base64` 和 `mimeType`。按路径传图需要 ACO 和 PAC Docs 都升级到支持的版本。

## Word 导出与音频

Word 导出会嵌入 PNG、JPEG、GIF 图片和上传的音频附件。音频以 Word 的 OLE 文件对象保存，合计上限 50 MB。Mac 版 Word 无法打开这种音频对象，可在 PAC Docs 里直接下载原文件。

已有的 PAC 文件音频链接可在编辑模式点击链接，选择「添加音频」关联同名原件，或点下载按钮保存原件。应用按文档和目标分别保存副本，不读取宿主机路径。源文件更新后需要重新添加。导出时没有副本的链接会保留并提示数量。访客不能下载这些关联副本，彻底删除文档时移除副本。

## 数据

数据卷 `/data` 下：

- `docs/<id>.ydoc` 保存正文、公开讨论和修订结果，共用一个 Y.Doc。
- `personal.json` 单独保存个人批注、关注和评论偏好、通知、个人任务提醒。
- `comment-images/<文档 ID 的哈希>/` 保存公开评论的图片，与正文附件分开。图片访问需要可见的文档和仍在使用该图的讨论。
- `docs/<id>.json`：元数据 `{id,title,parentId,order,createdAt,createdBy,updatedAt,updatedBy,icon?,cover?,coverY?,starred?,width?,fontSize?,headingNumbers?,hideInfo?,likes?,viewedAt?,trashedAt?,trashRoot?}`，文档树从这里派生。收藏、打开、点赞、移动不刷新修改时间。
- 创建者、修改者、评论作者、历史作者都是 `{kind,id,label,agent?}`。会话和 Bot 写的带 `agent: {driver, instanceId, name?}`（PAC 从会话的 Harness 填进 `x-pac-visitor`，`src/server/visitor.js` 读出来；SDK 的 `readVisitor` 暂不透传），界面显示对应标志、名字（Claude / Codex …）和 Harness 标签（Claude Code / Codex CLI …）；没有 `agent` 的旧记录显示通用星标和 “Agent”。
- `history/<id>/index.json` + `<seq>.ydoc`：历史版本快照。
- `assets/`：上传的图片，按内容 sha256 命名去重。
- `mirror-index.json`：Markdown 镜像写过的文件 → 文档 id + 内容哈希。
- 元数据里的协作与权限字段：`owner`、`classification`、`perms`、`allow`、`hideAvatars`、`visitCount`（`src/server/settings.js`），`members`、`share`（`src/server/sharing.js`），`shortcutOf`（快捷方式）。
- `groups.json`：用户组；`share-secrets.json`：对外分享的访问密码和已解锁的访客（不进元数据，文档列表不会带出去）；`board-templates.json`：画板社区模板。

## 分享与权限

- **角色**：所有者 / 可管理 > 可编辑 > 可阅读 > 无权访问。来源：协作者（人或用户组，`api/docs/:id/members`）、链接分享（`api/docs/:id/share`：`closed` / `org` / `anyone`，`view` / `edit`，可设密码）、上级文件夹（子文档继承，移动后按新位置继承）。都没设时是「组织内获得链接的人可编辑」。
- **服务端校验**：`server.js` 在所有 `api/docs/:id/*` 接口前按角色校验（读要可阅读，改要可编辑，删除 / 恢复 / 改分享要可管理，移动还要目标文件夹可编辑）；文档列表、搜索、回收站只返回有权限的文档；实时协同连接在 `collab.js` 的 `onConnect` 里校验：可阅读的连接只读，无权访问的拒绝。可阅读的人发评论走 REST，由服务端代写。
- **全网可看**：链接分享选「互联网上获得链接的人」后，外部的人不用登录就能阅读，可以设访问密码（每分钟最多试 10 次）。链接权限设成可编辑也只对组织内的人生效。电脑没有域名时，分享对话框先引导设置，域名可用后才公开。
- **组织外访客**：`x-pac-visitor` 里 `kind: "guest"` 或认不出来的访问者。`server.js` 的 `GUEST_READS` 列出他们能读的接口，其他接口（人员、用户组、历史、导出、搜索等）默认拒绝。文档列表只含链接指向的文档和它的子文档，文档信息不带账号 id 和协作者。文档里的评论看得到。停止分享、改密码或移入回收站后，已打开页面的协同连接会断开。公网入口是 `/pac/app/pac.docs/~guest/?doc=<id>`，约定见 [aco/apps](../README.md#应用和-aco-之间的约定)。
- **复制的链接**（`src/shared/links.js`）：有域名时是 `https://<域名>/pac/app/pac.docs/~guest/?doc=<id>#block-<块id>`，不论文档是否公开；没公开时页面给出「登录 PAC 打开」。没有域名时是 `[标题](pac-app:pac.docs?target=<id>#block-<块id>)`（`#` 编码成 `%23`），发到 PAC 对话里点开。复制链接不改变分享范围。二维码由 `toqr` 在本地生成。
- **申请**：`api/docs/:id/request` 带 `role`（阅读 / 编辑）、`move`（移动到哪个文件夹）或 `perm`（复制 / 导出 / 评论），所有者在通知里同意后自动授予或执行移动。
- **敏感信息**：`api/docs/:id/sensitive` 识别手机号、身份证号、银行卡号（`src/shared/sensitive.js`），分享对话框提示，开启对外分享前确认。
- Agent（线程、Bot）不受分享设置限制。

## Markdown 镜像

自部署版默认不挂载宿主机目录。需要此功能时，先为文档镜像准备独立的空目录并做好备份。

`PAC_MIRROR_DIR`（默认 `/mirror`）指向的目录存在且可写时，文档树会单向写成 Markdown 文件：祖先标题是目录，`<标题>.md` 是正文，有子文档的再加一个 `<标题>/` 目录。文件名去掉 `/\:*?"<>|` 和控制字符、限 80 字、空名变 `无标题`，同级重名按顺序加 ` (2)` ` (3)`。

- 内容变化或树变化（建/删/改名/移动/导入/恢复）后约 1 秒重排一次；启动时全量对齐。
- 图片复制到 `_assets/` 并改成相对链接；`[[doc:id|title]]` 改成目标文档的相对 `.md` 链接。
- `说明.md` 提示在这里改不会同步回去。被外部改过的文件不覆盖、不删除：新内容写到 `<名> (文档).md` 并记日志；删除也只删索引里记录过且没被碰过的文件，空目录顺手清掉。
- 镜像目录不存在或不可写就整体禁用（记一条日志），其余功能不受影响。
- 文件页通过 `pac_target` 传入所选文件的路径（也兼容 `target`）。镜像文件定位到对应文档。用户从文件页打开镜像外的 Markdown 或文本时，Docs 可直接阅读正文，点击「导入并编辑」会在文档库中创建副本。

启动时自动迁移旧版 mock 数据：`<id>.json` 里有 `content`（markdown）且没有 `.ydoc`，就转成 Yjs 文档并把 `content` 从元数据里去掉。

## 块 id 与 MCP

每个顶层内容块有稳定 id（`data-block-id`，粘贴/拆分时自动去重）。MCP 工作流：`doc.list` / `doc.search` 找文档 → `doc.read` 拿块 id → `block.*` 按 id 增删改移。服务端编辑走 Yjs 直接连接做最小差异写回，正在编辑的人实时看到变化、光标不丢。

markdown 扩展语法：高亮块 `:::callout{emoji="💡" color="yellow"}`（yellow/orange/red/green/blue/purple/gray）、文档引用 `[[doc:<id>]]`、待办 `- [ ]`、GFM 表格（合并单元格的表格按原始 `<table>` HTML 保存）、行内公式 `$E=mc^2$`（两侧不能是空格，后面不能紧跟数字）、公式块 `$$\n…\n$$`、附件 `[📎 文件名](api/assets/…)`、文本绘图 ```` ```mermaid ````。小组件是单独一行的叶子指令 `::名字{键="值"}`（值按 JSON 字符串转义，数组/对象先转成 JSON 文本）：网页/嵌入 `::embed{url="…" title="…" height="420"}`、HTML 块 `::embed{kind="html" html="…"}`、按钮 `::button{text="…" url="…" color="primary|default|green|orange|red|purple" align="left|center|right"}`、倒计时 `::countdown{title="…" target="ISO 时间"}`、投票 `::poll{title="…" options="[{\"id\",\"text\"}]" votes="{选项id:[{id,label}]}" multi="true" anonymous="true" closed="true"}`。分栏 `:::columns` 里每栏写成 `::::column{width="50"}` … `::::/column`，整体以 `:::/columns` 结束（栏宽和每栏内容都能往返），@日期写成 `2026-12-01`，@人写成 `@名字`，对齐和缩进不进 markdown（只读镜像可读即可）。

### 通过 MCP 提交文字修订

1. 将请求中的 `id`、`range` 和 `expectedRevision` 原样交给 `doc.read`。范围使用 ProseMirror 位置，左闭右开，最多 50 个顶层块，与分页、`tasksOnly` 互斥。返回 `selection.text`、按格式分开的 `selection.spans` 和相关块的标识，不附带整块 Markdown。
2. 只用 `canSuggest: true` 的文字片段。把片段的 `from`、`to`、`text` 分别作为 `from`、`to`、`original`，另给单行纯文本 `replace`（空字符串表示建议删除）。用 `doc.suggest_text({docId, expectedRevision, edits})` 一次提交 1–50 条。范围重叠、原文不符、跨格式或版本变化时整批不写。版本变化需让用户重新确认。
3. 点正文标记或打开「修订」审阅。普通 `doc.read` 用 `pendingTextSuggestions` 标识有待审文字的块。普通读取、Markdown 镜像、复制为 Markdown、Markdown 和 Word 导出都保留待审文字的原文。精确选区含待审内容时，片段的 `suggestion` 区分 `insert` 和 `delete`。版本检查使用完整正文，含未处理的修订。

分享前的敏感信息提示分别检查原文和应用文字修订后的内容，避免两个版本的号码连在一起导致漏检。

「⋯ › 翻译」也使用对话草稿。全文翻译会新建译文文档，需要导出权限。选区翻译会在原文中插入译文，需要编辑权限。

### 文档任务

输入 `/任务` 创建。点标题下的进度或「⋯ › 文档任务」集中查看，可搜索标题、章节、负责人和日期。点击任务名展开所在章节。编辑模式可以勾选、重新打开或修改负责人和日期。任务列表直接读取正文，包括嵌套任务。每条任务首段的第一个人员提及和最后一个日期是负责人和截止日期。

主页或任务面板里的「我的任务」汇总多篇文档。手机从文档库「⋯」打开。可按标题、来源、章节、日期检索，筛选今天到期、逾期和已完成的任务。列表只包含本人有权阅读的文档，不收录模板、独立版本和回收站。任务完成状态与正文同步，权限或版本变化后须重新核对。

点任务右侧铃铛可设一次个人提醒。选定的是固定时刻，之后修改截止日期不会移动提醒。只读负责人也可使用。接口用毫秒时间戳表示 `at` 和旧的 `previous`，未设置或取消用 `null`。设置提醒不改正文。服务重新启动会补发已到期且仍有效的提醒。改派、删除、已完成或失去阅读权限时移除提醒，到时仍待审的任务跳过通知。提醒只进入 PAC Docs。

Agent 用 `doc.read({id, tasksOnly: true})` 获取 `tasks` 和所在块的标识。每一项都有自己的 `taskId`，多条任务可共用一个顶层 `blockId`。明确要调整完成状态时调用 `doc.set_task({docId, taskId, done, expectedRevision})`。仅更新正文的复选框，保留子任务和其他属性。有待审修订的任务需先确认修订。

### Agent 修改已有内容

`doc.read` 同时返回正文、元数据、评论和各块的版本。正文版本覆盖完整的 ProseMirror 内容，包括块 ID 和标记，分页也能发现其他页的修改。线程、Bot 和身份不明的调用者必须提交本次读取的版本。应用在实际改动时再次比对，返回新版本后仍应重读核对关键结果。

| 动作 | 需要提交的版本 |
| --- | --- |
| 选区读取、`doc.suggest_text`、`doc.set_task` | 所有调用者都必须提供 `expectedRevision`。范围或任务来自同一版正文 |
| `block.insert`、`block.update`、`block.delete`、`block.move`、`doc.replace_text`、`history.restore` | `expectedRevision` 取自 `revision`。更新单块还可带上该块的 `expectedBlockRevision` |
| `doc.update`（含标题、位置和来源） | `expectedMetaRevision` 取自 `metaRevision` |
| `comment.add`、`comment.resolve` | `expectedRevision` 和 `expectedCommentsRevision`，前者保护正文里的评论锚点 |
| `comment.reply` | `expectedCommentsRevision` 取自 `commentsRevision` |

缺少版本返回 `version_required`。遇到 `version_conflict` 时，先重读并核对人的改动。以修改报告中某个段落为例，把原来的正文版本、块版本、块 ID 和候选 Markdown 交给只读的 `block.preview`，对照 `current` 与 `proposed`。

- `ready` 表示正文仍匹配。提交时仍需带原版本。
- `recompute` 表示目标块没变，其他内容有变化。按新内容重算后，带新正文版本和原块版本提交。
- `review` 表示同一块已被修改或删除。把差异交给用户，禁止换上新版本盲重试。
- `draft` 表示依据不足。可用 `doc.create` 另存草稿，保留原件。

收到 `save_unconfirmed` 时，写入结果尚未确认。先核对已保存的内容，避免重复提交。整份文档删除会影响子树，目前仅允许用户操作。通过网关确认身份的旧版人工编辑器可继续省略版本。生产环境的编辑 REST 写入和协作连接只接受用户身份，Agent 走 MCP。旧镜像无法证明支持版本检查时，ACO 对已有文档的 Agent 写入返回 `app_update_required`，仍可读取和另建草稿。经用户确认在应用中心更新 PAC Docs 至 0.3.6 或支持相同动作声明的后续版本，再重读后继续。

### 按主题编辑思维笔记

可用 Markdown 新建导图。将首行的 `mindmap` 换成 `mindnote` 会默认打开大纲。

```markdown
:::mindmap{layout="standard" theme="forest"}
# 发布计划
- [x] 确认范围
  > 已和设计团队核对
- 开发
  - 导入文件
  - 验收
:::
```

用 `doc.search` 搜索主题标题和描述，命中项带有 `blockId` 和 `topicId`。编辑已有导图时从 `doc.read` 获取 `revision`、目标块的 `id` 和 `revision`，再从该块的 `mindmap.outline` 获取主题 ID。大图可先用 `"mindmap":{"depth":1}` 查看前两级，随后用 `"mindmap":{"blockId":"块 ID","topicId":"主题 ID"}` 仅读一个分支，跳过图片数据和其他正文。`mindmap.relations` 只包含两端都在本次读取范围内的关联线。

向 `block.preview` 提交以下参数，检查 `status` 和 `proposedMindmap`，确认可写后用同一份参数调用 `block.update`。

```json
{
  "docId": "文档 ID",
  "blockId": "导图块 ID",
  "expectedRevision": "正文版本",
  "expectedBlockRevision": "块版本",
  "mindmapOps": [
    { "op": "update", "id": "主题 ID", "patch": { "note": { "done": true } } },
    { "op": "relate", "id": "主题 ID", "targetId": "另一个主题 ID", "label": "依赖", "arrow": "end" },
    { "op": "addChild", "parentId": "父主题 ID", "text": "回访用户" }
  ]
}
```

`mindmapOps` 与 `markdown` 二选一。每批最多 500 个操作，还支持 `moveTopic`（`id`、`parentId`、可选 `index`）和 `delete`（`id`）。`relate` 可修改同一张图内已有的关联线，`unrelate` 按相同的 `id` 和 `targetId` 移除关联。局部编辑保留原块和未删除主题的 ID，评论和主题链接仍能定位。用 Markdown 重建导图会重新分配主题 ID。可编辑的 PAC 源文件继续使用 `:::board` 保存完整数据。

### 来源与选区

`doc.create` 和 `doc.update` 可携带 `source`，例如 `{"appId":"pac.sheets","id":"book1","sheetId":"sheet1","range":"A1:C4","revision":4}`。用户点击文档标题下的来源按钮时，PAC App 打开目标对象并核对引用版本。引用只记录来源，无法据此还原历史内容。应用未安装时请由用户决定是否安装。

已获授权并完成同步后，文档页向 PAC App 报告文档 ID、选中的块 ID 和正文版本。保存中、断线或退出时清空。选区未附带正文，Agent 须按权限读取对象。

## 评论

- 选中文字、图形或一条修订发起讨论，也可以在文末写全文评论。点通知或 `#comment-<id>` 直达对应卡片。已解决的讨论可以重新打开。评论面板支持搜索作者、原文和回复，并按参与、提及、修订或私有批注筛选。
- 公开评论存入 Y.Doc 的 `comments`。文字上的 `comment` 标记指向对应讨论，多条评论可重叠。原文删除后仍保留引用，不会因为相同的文字再次出现就猜测新位置。删除最后一条消息时清理对应锚点。Markdown 不包含评论。
- 公开评论支持添加、粘贴和拖入 PNG、JPEG、GIF、WebP，也可单独发图。每条最多 4 张，合计不超过 10 MB。每图最多框选 12 处，标注以相对坐标保存，原文件不变。发送前图片保留在本次编辑会话内。发送失败会保留输入，可重新发送。
- 「仅自己可见」只支持个人文字批注。接口为 `GET/POST api/docs/:id/private-comments` 和 `PATCH/DELETE api/docs/:id/private-comments/:tid`。个人批注不进入共享正文、通知、公开链接或 MCP。只在本人的编辑器里按块、选中文字与原偏移显示虚线。
- 从公开评论的「⋯ › 让 Agent 起草回复」生成对话草稿。草稿只携带定位、版本和指令。用户确认发送后，Agent 用 `comment.list({docId, threadId, expectedRevision, expectedCommentsRevision})` 读取这一条讨论并起草回复，不自动发布或解决。
- Agent 新增评论时，`comment.add` 可提供唯一的 `quote`、原版的 `range` 或待审的 `suggestionId`。文字重复或找不到时须核对选区。回复和解决使用 `comment.reply`、`comment.resolve`，写入前检查上表列出的版本。

## 关注与通知

文档创建者默认关注。其他用户可从「⋯ › 关注文档更新」选择是否接收正文更新，同一篇文档在 30 分钟内连续更新时合并未读通知。评论面板的「评论通知」可跟随文档、关注全部公开评论或仅接收参与的讨论、提及和回应。用 `GET/PUT api/docs/:id/follow` 分别读写 `following` 和 `comments`（`inherit`、`all`、`involved`）。

主页铃铛列出全部通知，文档内还可以筛选当前文档。用 `GET api/notifications[?docId=]` 查看，`POST api/notifications/read` 标为已读。协作者评论不会触发额外的正文更新提醒。表情提醒原消息作者，改派或修改截止日期时提醒负责人，审阅结果提醒已保存修订的作者和公开讨论参与者。每次读取都检查当前阅读权限。

## 同步块

引用处使用源文档的阅读和编辑权限，转为普通内容时再次核对复制权限。只读源块、切换模式和收到远端刷新不会自动提交修改。连续编辑按保存顺序写回，每笔都核对 `expectedBlockRevision`。遇到并发修改时可对照最新内容，再决定使用哪一版。同步失败时请保留当前页面并重试。导出 Word 要求能阅读并导出源文档，否则只保留提示。

## 修订模式

模式按钮里选「修订」（每人自己选，记在本机）。之后自己写的字带 `suggestInsert` mark（绿色下划线），删掉的字不真删、带 `suggestDelete`（红色删除线）；删自己刚提的插入建议时才真删。相邻的增删合成一条建议；回车新起一段再输入也算同一条。

- **跨段删除**：被删的内容原样保留并标删除线；整块（含图片、小组件等）带块级 `suggest` 属性。接受后两段合并、整块移除；拒绝后一切还原。
- **新增段落 / 块**：带块级 `suggest: {kind: "ins"}`，左侧绿线；拒绝时把拆开的段落合回去。
- **格式修改**（加粗、颜色、链接等）：格式立即应用并带 `suggestFormat` mark 记录原操作，面板显示「设置格式：加粗」；拒绝时撤销。

点正文修订或顶栏「修订 N」可逐条或批量接受、拒绝，也可针对单条建议展开讨论。接受和拒绝只处理修订，讨论需单独解决。结果保存在 Y.Doc 的 `reviewResults`，跟随正文一起撤销和重做，保留后来新增的回复。协作者同步过来的改动不会被当成自己的修订。Markdown 和 Word 导出保留待审文字的原文。

## 历史版本

查看版本、比较差异和恢复正文需要编辑或管理权限。界面恢复时携带预览获取的 `currentRevision`，若已有新修改会提示重新对比。恢复正文使用当前仍存在的评论和解决状态，恢复到待审版本时清除相应的旧审阅结果。

- 每个文档最多 200 个版本；`auto` 版本先被淘汰，`manual` / `restore` / `before-restore` 永不淘汰。
- 快照规则：
  - `auto`：落盘时内容有变化，且距上个快照 ≥10 分钟，或本轮编辑者和上个快照的作者不是同一批；
  - 一次 Agent（线程/Bot）写入前，如果它和上次的写作者不同，先存一个 `auto` 快照把改动切开；写完再存一条 `agent` 版本；
  - `manual`：界面"保存当前版本"（可命名）；
  - `restore`：恢复时先存 `before-restore`（当前态），再记录 `restore`。恢复走 Yjs 写回，在线的人实时刷新，评论不受影响。
- `history.list` 查版本、`history.restore {docId, seq}` 恢复（需要确认）。界面对比高亮：新增绿、删除红、修改黄、移动蓝。

## 导入导出

- 导入：Markdown（原生语法全支持）、Word（mammoth → HTML → 编辑器结构，识别不了的一律变段落，内嵌图片存进 assets）。
- 导出：Markdown（保留 `[[doc:id|title]]` 等扩展语法）、Word（标题/正文/样式/列表/待办/引用/高亮块/代码/表格含合并单元格/图片/分割线）、PDF（浏览器打印，样式里只留标题和正文）。
- MCP：`doc.import`（`markdown` 或 `docxBase64`）、`doc.export`（`markdown` 文本或 `{base64, filename}`）。

## 界面（对齐飞书文档）

- **导航**：主页提供新建、上传和可搜索的模板库。最近访问、归我所有、最近更新及收藏均可用列表或卡片浏览。文档树支持拖动排序与右键操作。置顶按本机的 Docs 实例保存，与收藏分开。⌘K 搜索标题和正文，⌘\ 切换侧栏。侧栏依次提供搜索、主页、收藏和回收站。最近访问默认显示最近打开的四篇文档，可展开查看全部。点击「我的文档库」打开根目录，点击旁边的 ＋ 可新建文件夹。进入文件夹后可新建文档、子文件夹，或用「移入文档」整理已有内容。文档也可从最近访问、列表或文档树拖入文件夹。打开或切换文档时保留侧栏的展开或收起状态，正文和目录在右侧显示。窄窗口使用抽屉，点击收起按钮或遮罩即可关闭。
- **顶栏**：显示标题、收藏、所在位置、同步状态和协作者。阅读模式在本地关闭正文编辑，仍能接收协同更新，不改变访问权限。分享可复制链接或导出 Word、Markdown、PDF。评论面板可查看和处理讨论，历史记录、查找、页宽设置（默认 / 较宽 / 全宽）等在 ⋯ 菜单中，分组和顺序同飞书（页宽 / 演示 | 关注 / 查找 | 快捷方式 / 移动 / 置顶 / 收藏 | 模板 / 副本 / 下载 / 翻译 | 打印 | 另存为版本 | 文档权限 | 文档信息 / 历史记录 | 更多 | 删除），PAC 独有的项收在「更多」里。
- **标题区**：封面（精选横幅、渐变预设或上传图片，可拖动调整图片位置）、大图标（表情选择器）、悬停出现「添加图标 / 添加封面」、自动增高的标题、创建者与最近修改。
- **编辑器**：块手柄显示块类型图标（空行显示 ＋），点开块菜单（顺序同飞书）：快捷转换网格、缩进和对齐、字体/背景颜色、评论、剪切、复制、创建副本、翻译（在下方插快译）、删除、转换为子文档、保存为模板、复制链接（`?doc=<id>#block-<块id>`）、创建同步块、在下方添加；拖动移动块。`/` 打开分组命令列表，行首 ＋ 打开基础块图标网格和常用插入项，两者均可搜索；`@` 提及人、日期（今天/明天/后天/下周）、文档；`[[` 引用文档。选中文字出白色浮动工具栏：正文/标题转换、对齐、粗体、删除线、斜体、下划线、行内代码、链接、字体与背景色板（飞书 7 色 + 2 行背景色）、更多（复制选区链接、翻译、站内搜索、网页搜索、转换为子文档、保存为模板、收录到词典、查词典）、评论。`POST api/docs` 带 `content`（ProseMirror 块数组）时直接用这些块建文档（去掉评论锚点和块 id），「转换为子文档」用它。主页列表同飞书：最近访问 / 归我所有 / 收藏 / 自建视图，筛选、显示设置（显示哪些列）、列表 / 卡片、点列头排序，每个标签的设置存在本机 `docs-home-views`。模板库分类同飞书，「新建到 ✎」选位置。未命名的文档叫「未命名文档」（旧数据的「无标题」加载时改名）。链接悬停卡片（打开、编辑、复制、取消链接）；表格工具条（插入行列、合并/拆分、标题行/列、删除）；图片工具条（左/中/右对齐、拖边缩放、查看原图、下载、删除）；代码块（语言选择、自动换行、复制）；高亮块（换图标、7 种底色、取消高亮块）；公式（KaTeX 实时预览）；附件卡片（类型角标、大小、预览、下载）；日期胶囊（过期变红，点开改日期）。标题左侧折叠箭头（本机记忆）；粘贴纯文本 Markdown 自动转格式；粘贴/拖入图片和文件自动上传；Tab / ⇧Tab 缩进。
- **插入多样内容**：`/网页` 嵌入网址，哔哩哔哩、YouTube、优酷、腾讯视频、Vimeo、Loom、Figma、CodePen、码上掘金、Canva、Airtable、Google 地图自动换成播放器/嵌入地址，其它网址直接嵌入（对方禁止嵌入时用「在新窗口打开」）；未选中时盖一层遮罩，滚动文档不被 iframe 吃掉，底边拖动调高度。`/HTML 块` 在无同源权限的沙箱 iframe 里运行。`/按钮`（文字、链接、六种样式、对齐）、`/倒计时`（每秒刷新，到期显示已结束）、`/投票`（单选/多选/匿名、结束与重新开始，票存在块属性里随协同同步）。`/流程图` `/UML 图` `/文本绘图` 插入 Mermaid 代码块，可在代码/分屏/预览间切换，阅读时只显示图。`/音视频` 上传后在附件卡片里直接播放。
- **文档功能**：⋯ 菜单里的「演示模式」（⌘⇧P）按一、二级标题分页全屏放映，←/→/空格翻页，Esc 退出；「章节标题编号」给正文标题和目录加 1. / 1.1 编号；「显示文档信息」控制标题下的创建者和修改时间。文末的双向链接列出引用了当前文档的文档，点引用段落直接跳到那一块。
- **任务**：待办行末悬停出现「+ 负责人 / 截止日期」，选人和日期后写成行末的 @人 和日期胶囊（markdown 里是 `- [ ] 整理需求 @小王 2026-12-14`）。未完成且过期的日期标红、今天到期标蓝，完成后变淡。
- **高级块**：`/同步块`（块菜单「创建同步块」复制后在别处插入，或按文档→块选择；任一引用处修改都写回源块，其它引用处 4 秒内刷新；「取消同步」变成普通副本）。接口 `GET api/docs/:id/blocks`、`GET/PUT api/docs/:id/blocks/:blockId`（PUT 带 `expectedBlockRevision`）。`/局部模板`：块菜单「保存为局部模板」把选中的块存进 `snippets.json`（去掉块 id 和评论），`GET/POST api/snippets`、`DELETE api/snippets/:id`。`/日程`（时间、地点、参与人、备注，「添加到日历」下载 .ics）、`/OKR`（目标与关键结果、进度条和整体进度）、`/信息收集`（六种题型、必填、匿名，填写/结果两页，导出 CSV，停止/重新收集）。markdown 分别是 `::synced{…}` `::event{…}` `::okr{…}` `::form{…}`，属性里的数组和对象是 JSON 字符串。
- **AI 速览 / 翻译**（⋯ 菜单）：在 PAC 里打开时交给 Agent：AI 速览在文首插入或更新一个要点高亮块；全文翻译在同目录新建译文文档；翻译所选文字把译文插在原文下方。Agent 用 MCP 读写，带版本号。单独打开的页面提示「在 PAC 中打开文档后可用」。
- **网页链接 / 订阅号文章**：粘贴单独一个网址后弹出「显示为 链接 / 标题 / 卡片 / 预览」；`/链接卡片` `/订阅号文章` 直接插卡片（`::link{…}`）。卡片显示标题、摘要、封面和站点，公众号文章读 `msg_title` 等页面变量并标「公众号文章」。服务端 `GET api/unfurl?url=` 只抓公网地址（拒绝内网，重定向逐跳检查，10 秒 / 3MB 上限；测试用 `PAC_DOCS_ALLOW_PRIVATE_FETCH=1` 放开）。飞书妙记、飞书问卷、腾讯问卷、问卷星链接自动嵌入。
- **剪存**（⋯「更多 › 剪存网页到文档库」）：抓网页正文（公众号 `#js_content` / `article` / `main`），去掉脚本、导航、表单，图片用 `data-src` 并转绝对地址，存成新文档，文首注明来源。`POST api/clip {url, parentId}`。
- **复制为公众号格式**（⋯）：把正文连同内联样式写入剪贴板（`text/html`），粘到公众号编辑器保留排版。
- **版本管理**（⋯「另存为版本」）：复制当前内容新建一个命名版本（V2.0 等），每个版本独立编辑；标题旁的版本标签切换主版本和各版本。版本是主文档下带 `versionOf` / `versionName` 的子文档。`GET/POST api/docs/:id/versions`（同名 409）。
- **词典**只在当前文档的词条块内查找定义。PlantUML 代码块保留源码，Mermaid 图表可在本地预览。
- **子页面列表**（`/子页面列表`，`::subpages{…}`）：实时列出当前文档的子文档（列表 / 卡片），可直接新建子页面。
- **快捷方式**（文档树 ⋯「添加快捷方式到」，`POST api/docs/:id/shortcut {parentId}`）：快捷方式是带 `shortcutOf` 的树条目，自身没有正文；树里显示原文档的标题和图标加 ↗ 角标，点击或用它的 `?doc=` 打开都会转到原文档；原文档进回收站后显示「已失效」。不进搜索和主页列表。
- **AI 生图**（`/AI 生图`，对应飞书即梦 AI）：描述画面后交给 PAC Agent 生成，Agent 用 MCP `asset.upload`（png/jpeg/gif/webp，≤10MB）上传后用 `block.insert` 插在光标所在块下方。Agent 没有生图能力时会直接说明。
- **离线编辑**：断网时顶栏显示「已离线，改动会在重连后同步」，照常编辑；服务器尚未确认的改动存在本机 `localStorage`（`docs-offline:<id>`），关掉页面再打开会先恢复再同步，服务器确认后清除。
- **思维导图与思维笔记**  用 `/脑图` 插入示例导图，用 `/思维笔记` 从空白大纲开始，或在首页导入 XMind、FreeMind 和 OPML。导图里 Tab 添加子主题，Enter 添加同级，Shift + Tab 插入父主题。大纲里 Tab 缩进，Shift + Tab 提升一级。支持框选和批量编辑、关联线、查找替换、图片、描述、链接、完成状态、评论、协作者定位和文档引用。见[完整操作、导入导出及兼容范围](../mindmap/README.md)。
- **阅读与批注**　目录随滚动高亮，空间不足时可从右下角打开。可用宽度足够时，正文和评论或任务并排显示，选中文字后的工具栏随正文宽度调整。评论卡片对齐锚点、自动避让，激活卡片贴住锚点，可回复、解决、删除自己的评论。文末可点赞和发表全文评论。
- **键盘操作**　从按钮打开菜单后，用 ↑ ↓ 移动焦点，Home 和 End 跳到首尾，→ 打开子菜单，Enter 确认，Esc 逐层返回。在评论或任务搜索框里按 Esc 先清空搜索，再按一次关闭面板。
- **帮助中心**（右下角 ? 或 ⋯「更多 › 帮助中心」）：文档常见问题、画板常见问题（可搜索）、浏览器兼容性（检测当前浏览器版本与所需特性）、更新日志。浏览器缺少所需特性时主页顶部出现兼容性提示；编辑区检测到 Grammarly、LanguageTool、网页翻译、Dark Reader 等会改写内容的扩展时，文档顶部提示冲突和解决办法。内容在 `src/client/help.tsx`。
- **目录与查找**　目录可按标题搜索，用上下键导航、左右键收起和展开子标题。标题块菜单支持复制整个章节。按 Ctrl/⌘+F 查找，Ctrl/⌘+Shift+H 替换。可以区分大小写、限定选区和全部替换。查找时展开全文，退出时保留当前匹配可见。逐段匹配，不跨表格单元格或日期等行内对象。
- **历史记录**：整页预览 + 右侧版本列表（按天分组、作者、命名版本），「标出变化」开关（新增绿、删除红、修改黄、移动蓝），一键还原。
- 首次同步完成前显示骨架屏；Agent 写入时顶部出现"某线程 正在编辑"，被改的块闪一下。深色模式跟随宿主。

```sh
# 在仓库根目录运行。前端和后端分别使用独立终端。
npm --prefix aco/apps/docs install
npm --prefix aco/apps/docs run dev
data="$(mktemp -d)"
PAC_LISTEN_HOST=127.0.0.1 PORT=38915 PAC_DATA_DIR="$data" PAC_MIRROR_DIR="$data/no-mirror" npm --prefix aco/apps/docs start
npm --prefix aco/apps/docs test
# 文档界面回归测试需要先构建，并安装 aco/runtime 的 Playwright 浏览器。
npm --prefix aco/apps/docs run build
node --test aco/tools/office-docs.mjs
WEBKIT=1 node --test aco/tools/office-docs.mjs
node --test aco/tools/office-smoke.mjs
docker build --build-context sdk=aco/app-sdk --build-context pac-mindmap=aco/apps/mindmap -t pac/docs:dev aco/apps/docs
```
