# PAC Sheets（pac.sheets）

> 以下是应用接口与开发说明。使用自部署版时，先阅读[本地安装、访问边界和可用功能](../README.md)。

PAC Sheets 是 PAC 自研的电子表格应用，功能和交互对齐飞书表格。一个容器提供网页和 MCP 端点。Agent 通过工具写入的数据会同步到打开的表格窗口。

对应方案 06 章 6.3、6.11。

## 从 0.2.10 升级到 0.3.0

原有 24 个 Agent 工具继续可用。新增 8 个工具，涵盖命名区域、下拉列表查询，以及填充、替换和条件格式的预览与写入。工具权限有变化，ACO 会要求单独确认这次升级。表格应用沿用原数据卷，无需手工导出再导入。通过 ACO 应用管理升级时，系统会在启动新版本前备份数据卷。如果新版本启动失败，系统会尝试用这份快照和旧版本恢复。

升级后可以打开已有工作簿，核对公式结果和已保存版本，再让 Agent 调用 `fill.preview` 检查预计填充的范围。PAC 文件页的只读预览还需要配套的 PAC App。旧客户端仍可从表格首页导入。

## 常用操作

- **从 PAC 文件页查看表格**。在「打开方式」中选择 PAC Sheets，可先切表、查找和查看公式。点「导入副本」才会新建可编辑的工作簿。修改副本不会回写原文件。此入口需要支持文件传递的 PAC App 和支持预览的 PAC Sheets。旧版可从首页选择本地文件导入。
- **从另一份工作簿引用命名区域**。点「菜单 → 数据 → 跨表引用 → 新建跨表引用」，打开源表格，从命名区域中选择「销量」。公式 `=IMPORTRANGE("源工作簿ID","销量")` 跟随工作簿级名称，`=IMPORTRANGE("源工作簿ID","华东!销量")` 使用「华东」工作表的局部名称。拖选或手动修改范围后使用固定地址。若源工作簿已变动，先核对更新后的范围，再确认引用。点「断开引用」会重新检查复制权限，并把结果保留为普通值。
- **做一张跨表看板**。在空白汇总页点「插入 → 图表」，选择来源工作表和数据范围。编辑已有图表时，在「类型与数据」中点范围右侧的选区按钮。要让 1、2、10 按实际间距排列，可在折线图中取消「将标签视为文本」。
- **核对汇总数字**。在透视表上双击数值或从右键菜单查看明细。可以查找、定位原行，具备复制权限时还能把匹配记录的当前值和数字格式另存为工作表。新表是独立快照。
- **按货号带出品名和价格**。若明细表 A 列是货号，B、C 列是品名和单价，在核对表 A2 到 A30 填货号，再在 B2 输入 `=XLOOKUP(A2:A30,明细!A2:A500,明细!B2:C500,"未找到")`。请预留 B2 到 C30 作为结果区。点结果格可回到公式，若有内容阻挡可从提示中定位。一个货号有多条记录时，用第六个参数 `-1` 从后往前查找。
- **统一录入选项**。选中目标列后点「下拉列表 → 复用已有列表」，按工作表名或选项搜索。引用列表可保留来源，也可以关闭「跟随原数据更新」复制当前值。自定义列表超过 32 项后支持分页和查找，编辑时用 Alt 加上下方向键调整顺序。
- **跨工作簿复用列表**。使用 PAC 用户身份打开「复用已有列表」，在「当前工作簿」选中已保存的规则并点「存为我的列表」。在另一份表里选「我的列表」，搜索名称、选项或输入提示，点「使用列表」，核对范围后确定。选项、颜色、单选或多选等设置复制到目标表，原来的引用地址不会跟过去。仅账号本人可查看个人列表。更新、改名和删除不会改动已应用的副本。

## 功能

| 类别 | 内容 |
| --- | --- |
| 首页 | 最近访问、收藏、回收站、搜索和空白表格。模板中心可搜索、预览和使用 4 个内置模板，支持切换工作表和查看公式。可选择或拖入 XLS、XLSX、XLSM、ODS、Numbers、CSV、TSV 和 TXT，支持文本编码、分列预览和指定纯文本列 |
| 副本与个人模板 | 创建副本前确认名称和源文件版本。使用 PAC 用户身份可从当前表格或已保存版本创建、更新个人模板。模板保存在数据卷中，按网关用户 ID 隔离。使用模板会创建独立工作簿 |
| 顶栏 | 改标题、收藏、保存状态、在线协作者、分享、复制链接、权限设置、创建副本、导入、下载、打印、历史记录和删除 |
| 全网可看 | 创建者在「分享」里开启后，外部的人不用登录，通过这台电脑的域名打开链接，只能查看。内容约 15 秒更新一次。隐藏的工作表和公式会一起公开，评论不会，也不能导出或下载附件。停止后原链接作废。需要先设置域名 |
| 工作表 | 在上方标签新增、双击改名、拖动排序、复制、隐藏、设置标签色和保护。全部工作表列表支持按名字搜索和键盘切换 |
| 工具栏 | 展开时分两行显示，收起时只显示图标。手机上左右滑动单行工具栏，点左侧菜单浏览全部功能。菜单与工具栏共用命令，快捷键见 `src/client/shortcuts.ts` |
| 网格 | 画布按可见范围绘制，单表最多 10 万行、1000 列。支持名称框定位单格、范围、整行或整列，⌘/Ctrl 多选，Shift 扩展，拖动移动或复制，双击自适应，冻结行列和缩放 |
| 输入 | 双击或 F2 编辑，中文输入法，Alt+Enter 换行，Tab 连续录入，⌘/Ctrl+Enter 填满选区。纯文本保留前导零和等号。切回常规后重新编辑并按 Enter 才计算 |
| 样式 | 字体、局部格式、删除线、颜色、边框、合并、对齐、文字方向、自动换行、数值格式、格式刷和清除格式 |
| 公式 | 覆盖仓库收录的 536 个飞书函数名。输入补全、参数提示、彩色引用、跨工作表点选、F4 切换绝对引用。支持用 `A1#` 引用整块数组、从结果格定位源公式和定位阻挡格。可用 IMPORTRANGE 从其他 PAC 工作簿选取范围或命名区域 |
| 命名区域 | 选区后在名称框输入名称创建，再输入可定位。「菜单 → 数据 → 名称管理」可改引用位置、指定工作表作用域或删除，手机上从「数据」打开。公式中输入名称前缀可补全，例如 `=SUM(季度收入)`。下拉列表的「引用数据」也可选择命名区域 |
| 网络数据 | 从公开网址获取 CSV、TSV、网页表格和列表、XML、RSS 或 Atom。公式栏显示来源，可手动更新、重试或转为普通值 |
| 查找替换 | 在选区、当前工作表或所有可见工作表按显示值、原始值或公式查找。支持正则表达式、仅可见单元格和结果分页。批量替换可逐格预览、排除匹配项并一次撤销 |
| 筛选与排序 | 按值、条件、填充色和字体颜色筛选，支持多关键词、追加选项和组合条件。可保存命名视图并复制链接，或临时使用「筛选结果仅我可见」。可按相对日期、条件格式显示色筛选，按多关键字、自定义次序和颜色排序，可只调整可见行 |
| 条件格式 | 突出单元格、排名、重复与唯一、平均值、日期、自定义公式、色阶、数据条、图标集。可对多个区域设同一规则，拖动优先级，按选区清除 |
| 数据 | 彩色单选与多选、跨表引用及复用、0/1 复选框、数字、日期和文本长度验证。整列设置默认跳过标题，可选择包含首行。支持按行列分组、预览重复记录和按列指定类型的分列 |
| 透视表 | 跨工作表框选源区域和放置位置，按分类或指定值排序筛选。导入手动排列的 Excel 透视表后可切回原表顺序。13 种汇总方式，7 种值显示方式，行列小计、分层列标题和多指标纵向排列。支持元素、日期、数值分组和计算字段，可更换数据源、核对对应列或保留当前结果为普通单元格 |
| 插入 | 浮动图片、单元格图片、链接、附件、日期选择器和日期提醒。`IMAGE` 支持等比缩放、拉伸、原尺寸和指定宽高。到期时向正在查看工作簿的收件人提示，也可从「更多 → 我的提醒」查找待提醒和已到期的单元格 |
| 图片 | 按住 Shift 多选，方向键微调，双击查看原图。可成组移动、在工作簿内跨表剪切、按选区或整表转换浮动和单元格图片。转换时可核对冲突、选择替换并整体撤销 |
| 附件 | 一格可放多个附件，支持批量拖入、粘贴、进度显示、取消和单独重试。悬停重命名或下载，点击预览并切换附件，工作簿可切表、查找并查看公式及图表，CSV 和 TSV 可切回原文，表格附件可转成独立工作簿 |
| 链接 | 选中单元格按 ⌘/Ctrl+K，链接到网页、工作表、跨表选区或命名区域。原文字不变时只添加链接，保留数字、日期和公式。表格内可右键「复制选区链接」，在同一台 ACO 的其他表格中粘贴并打开。直接返回 `HYPERLINK` 的公式也可点击 |
| 评论 | 按内容、作者或地址查找讨论，复制随插删行列更新的定位链接。支持回复、@、图片、表情回应、解决与重新打开。网关用户只能修改自己的留言，创建者还可删除他人留言 |
| 图表 | 14 种图表可切换，支持同簿跨表取数、连续数值或日期坐标、框选多块数据、引用单元格作为图例、分类汇总、排列图单列计数与尾项合并、柱间距和数据点样式、组合图左右轴、主题色、拖动缩放、复制和下载图片。导入的静态图表可改用工作表数据。另有折线、柱状和盈亏迷你图，支持统一坐标与极值标记 |
| 剪贴板与填充 | TSV 和 HTML 复制，粘贴样式、合并和公式，选择性粘贴值、格式、公式或数据验证，转置。复制和粘贴跳过筛选隐藏行。填充柄支持数列、编号、月末、工作日、周、月、季度和年份，复制或填充时可带上验证规则 |
| 状态栏 | 选区求和、平均值、计数、数值计数、最小值和最大值，可选显示项。支持高亮所在行列、卡片视图和缩放 |
| 协作 | 实时选区、单元格历史、自动快照、命名版本、只读查看和还原。断线后本机缓存待提交操作。重连时校验撤销、重做和剪切涉及的内容，冲突时保留协作者的新值 |
| 保护 | 保护工作表或指定区域，给协作者编辑权限。通过分享设置分别控制复制内容和创建副本、打印、下载 |
| 窄屏与触控 | 点选单元格后在公式栏输入，或双击直接编辑。拖动手柄扩大选区，点「选区」可复制、粘贴或插入行列。键盘弹起后仍能看到编辑位置。点「卡片」可逐行滑动、查找和录入。浅色和深色模式跟随系统或 PAC 窗口 |
| 输出 | 工作簿下载为 XLSX 或 ODS，当前表下载为 CSV 或 TSV，选区或工作表导出 PNG。分页预览可设置纸张、缩放和重复冻结行，通过系统打印保存为 PDF |

## 里面有什么

| 路径 | 做什么 |
| --- | --- |
| `src/shared/formula.js` | 引用解析、公式求值、引用平移和调整、函数说明 |
| `src/shared/format.js` | 数字格式显示、输入识别、日期序列号 |
| `src/shared/charts.js`、`chartFields.js`、`chartRanges.js` | 画布、打印和 Excel 共用的图表数据、字段引用及多区域对齐 |
| `src/server/xlsxCharts.js`、`readDrawings.js`、`readCellPictures.js` | Excel 图表、组合图形、单元格图片和批注的写入与导入 |
| `src/server/xlsxPivots.js`、`readPivots.js`、`xlsxViews.js`、`xlsxFilters.js` | Excel 透视缓存、成员筛选、命名视图及共享筛选 |
| `src/server/xlsxControls.js`、`xlsxValidation.js`、`xlsxSparklines.js` | 单元格复选框、验证设置和迷你图 |
| `src/server/readOds.js`、`writeOds.js`、`odsFormula.js` | OpenDocument 工作簿与常用公式 |
| `src/server/arrayResults.js`、`xlsxArrays.js` | 核对 XLSX 动态数组与 ODS 矩阵的结果范围、缓存和元数据 |
| `src/shared/model.js` | 数据结构和全部编辑操作（服务端和浏览器共用） |
| `src/shared/rows.js`、`dimensions.js` | 稀疏区域遍历、合并记录、去重、排序及整行整列移动 |
| `src/shared/editSize.js`、`reminders.js` | 批量编辑大小检查、提醒收件人匹配、校验与定位 |
| `src/client/ReminderPanel.tsx`、`Extras.tsx` | 当前工作簿的提醒查询、设置与到期提示 |
| `src/shared/condition.js`、`filter.js` | 条件格式求值、筛选条件和显示值 |
| `src/shared/addresses.js`、`imports.js` | 名称框和选项引用地址、跨表引用、缓存更新和递归读取限制 |
| `src/shared/rangeIndex.js` | 验证与条件格式的多区域查找、相交及清除 |
| `src/shared/permissions.js`、`protection.js` | 复制、下载与受保护区域的编辑检查 |
| `src/shared/history.js` | 本地撤销重做和冲突检测 |
| `src/shared/pivot.js`、`src/shared/pivotGroups.js` | 数据透视表计算、分组与筛选 |
| `src/server/` | HTTP 接口、SSE、MCP 工具、文件预览与导入导出、模板、历史版本 |
| `src/client/` | React 界面（画布网格在 `Grid.tsx` + `render.ts`） |
| `src/shared/fill.js`、`fillSeries.js`、`validationTiles.js` | 网格和 Agent 共用的填充、日期序列、验证区域复制 |
| `src/shared/revisionDiff.js`、`revisionRecovery.js` | 版本与当前工作簿的差异、局部还原的可编辑性与内容预览 |
| `src/shared/listCatalog.js`、`search.js`、`replace.js` | 已有下拉列表、按范围查找和替换 |
| `src/server/personalLists.js`、`src/client/PersonalLists.tsx` | 个人列表的账号隔离、来源核对和版本冲突处理 |
| `src/client/workbook.ts`、`pendingStore.ts` | 本地编辑、重放、分批保存和本机恢复 |
| `src/client/LocalRecordsPanel.tsx` | 核对本地记录、定位、逐格采用和删除 |

## 接口

| 路径 | 做什么 |
| --- | --- |
| `/` | 网页界面（`dist/`），`?target=<工作簿 ID>&sheet=<工作表 ID>` 直接打开 |
| `GET/POST /api/workbooks` | 列出（`view=recent\|starred\|trash`、`q=`）、新建（可带 `template`） |
| `GET/PATCH/DELETE /api/workbooks/:id` | 读取、收藏、移到回收站（`?purge=1` 彻底删除）。读取支持 `If-None-Match`，版本不变时返回 304。移到回收站、恢复和彻底删除可带 `If-Match`，版本变化时返回 412。旧版 `PATCH viewed` 仍保留 |
| `POST /api/workbooks/:id/view` | 按 PAC 用户记录最近访问。独立于编辑版本和修改时间，保留最近 500 份表格的访问时间 |
| `POST /api/net` | 提交 `calls`，每项包含 `fn` 和 `args`。`refresh` 为真时跳过已完成的缓存。返回逐项的结果、时间与估算大小。批次过大时，结果中为 `null` 的条目需要拆开重试 |
| `GET /api/creations` | 新建、导入和创建副本可携带 `Idempotency-Key`。遇到网络中断时，用同一网关身份和请求头查询创建结果，不同创建操作应使用不同的键 |
| `GET /api/templates`、`GET /api/templates/mine` | 查看内置或当前用户的个人模板。个人模板的详情、改名和移除使用 `GET/PATCH/DELETE /api/templates/mine/:id` |
| `POST /api/workbooks/:id/template` | 保存或更新个人模板。可指定命名版本，更新时检查模板版本 |
| `GET /api/lists/mine` | 当前用户的个人列表。单项通过 `GET/PATCH/DELETE /api/lists/mine/:id` 按版本读取、改名或移除 |
| `POST /api/workbooks/:id/lists` | 从可复制的工作簿保存选项快照，核对 `sheet`、`ruleId`、`expectedVersion` 和当前选项的 `signature`。覆盖同名列表需显式确认并提交 `listId` 和 `version` |
| `POST /api/workbooks/:id/files` | 附件原始字节，使用 `x-filename` 和 `Content-Type`。评论图片在本工作簿上传后仅引用返回的 `id`、`name`、`size`、`type`。预览使用 `GET /api/workbooks/:id/files/:fileId`，下载带 `?download=1` |
| `POST /api/workbooks/:id/ops` | 带 `expectedVersion` 执行一组编辑操作，版本冲突返回 409 和最新内容。设置 `includePivotResults: true` 后按操作顺序返回 `pivotResults`，不含删除操作 |
| `POST /api/workbooks/:id/{restore,duplicate,presence}` | 从回收站恢复、创建副本、更新在线状态。副本可指定 `?version=<命名版本 ID>` |
| `/api/workbooks/:id/history[/:v[/restore]]` | 最近 200 份自动快照、读取和还原。通常每 3 分钟最多保存一次，Agent 写入和版本还原前单独保存。还原时检查 `expectedVersion` |
| `GET /api/workbooks/:id/cellhistory?sheet=…&cell=…` | 读取该位置最近 500 条内容记录。按工作簿滚动保留约 8 MiB 的日志及 64 MiB 的去重图片。还原自动快照会重置这份日志 |
| `GET /api/workbooks/:id/cellhistory/:image` | 查看历史图片。请求复制或下载时分别使用 `?copy=1`、`?download=1`，以当前工作簿权限为准 |
| `/api/workbooks/:id/versions[/:v]` | 命名版本列表、保存与读取。保存传 `expectedVersion`，改名、删除与恢复传 `expectedRevision`。回收站内版本不能通过旧链接、导出和副本接口读取 |
| `GET /api/workbooks/:id/versions/:v/meta` | 只读版本重新连接时核对版本状态和源表权限 |
| `GET /api/workbooks/:id/versions/receipt` | 使用与保存相同的 `Idempotency-Key` 向当前账号返回保存回执 |
| `GET /api/workbooks/:id/permissions` | 当前创建者、复制和下载设置、版本号 |
| `GET /api/workbooks/:id/source` | 按复制权限读取引用源。支持 If-None-Match |
| `GET /api/workbooks/:id/export?format=xlsx\|ods\|csv\|tsv` | CSV 和 TSV 可指定 `sheet`。四种格式都可指定命名版本 `version` |
| `POST /api/import-preview` | PAC 文件的只读预览，正文为文件字节，`x-filename` 为编码后的文件名。不创建工作簿，不接受文件路径或下载地址 |
| `POST/DELETE /api/imports` | 浏览器上传先暂存文件，可停止。提供 32 位小写十六进制的 `Idempotency-Key` 和独立的 `x-import-ticket`，`x-import-size` 为字节数。最多 4 份共用 32 MiB 内存，未提交的完整上传 60 秒后释放 |
| `POST /api/import` | 使用与暂存时相同的网关身份、请求标识和票据建表，也可不带票据直接上传文件。`x-filename` 为编码后的文件名。文本设置用 `x-import-options` 传递 JSON，支持 `encoding`、`separator`、`text` 和从 0 开始的纯文本列号数组 `columns`。 |
| `GET /api/workbooks/:id/files/:fileId/preview`、`POST /api/workbooks/:id/files/:fileId/import` | 预览工作簿或从附件新建表格。可传 `name`、`version`，以原表当前的副本和下载权限为准，转换前重新确认附件引用 |
| `/api/events` | SSE。数据变化和在线状态通过 `change`、`presence` 刷新。到期提醒通过 `reminder` 发给打开对应表格的收件人。评论、回复、表情和选中的 @ 账号通过 `commentNotice` 向当前表内的相关用户提示 |
| `/healthz` | 健康检查 |
| `/mcp` | MCP 端点，工具见 `pac-app.json` |

### Agent 操作

先用 `sheet.list` 获取工作表 ID、已用区域和版本。所有写入已有工作簿的工具都可传 `expectedVersion`。`range.write`、`range.name`、`range.fill`、`range.replace`、`conditional.set` 和复用列表时的 `validation.set` 要求提供该版本。发生 `version_conflict` 时重新读取，核对变化再提交。

| 任务 | 读写方式 |
| --- | --- |
| 命名区域 | `sheet.list` 传 `withNames: true` 查看名称和作用域。`range.read` 的 `range` 可填名称，回执为实际工作表和地址。写值仍需指定实际地址。`range.name` 可 `add`、`update`、`remove`，`sheet` 指引用位置，`scope` 省略时整个工作簿可用 |
| 读取大表 | `range.read` 传 `limit`、`offset`，按需启用 `skipEmpty`、`visibleOnly` 或 `view`。用返回的原表行列坐标定位，翻页使用 `nextOffset` 和同一版本。可查格式、验证、条件格式、迷你图与透视明细 |
| 查找与替换 | `range.find` 定位，`replace.preview` 核对可替换数量、跳过原因和样例。向 `range.replace` 传相同范围、原文、替换文字和版本，可用 `expectedCount` 校验数量。Agent 替换只支持字面文本 |
| 延伸序列 | 用 `fill.preview` 预览 `source` 和包含源区域的 `range`，再用 `range.fill` 写入。目标格已有内容时需显式传 `overwrite: true` |
| 设置条件格式 | `conditional.preview` 比较修改前后的显示，`conditional.set` 可按规则 ID 编辑、移动或移除，也可按区域清除 |
| 验证与选项 | `dropdown.list` 搜索可见工作表中的列表，按同表相同设置合并。调用 `validation.set` 时以 `reuse.sheet`、`reuse.ruleId` 指定来源。传 `reuse.asValues: true` 可复制独立选项 |
| 汇总与图表 | `sheet.list` 可附带 `withFilters` 和 `withCharts`。`pivot.create` 指定来源和目标，`pivot.refresh` 刷新。`chart.add` 的 `sheet` 是放图的工作表，`sourceSheet` 是同簿来源。迷你图限同一工作表 |

### 数据与版本

工作簿保存在数据卷 `/data/workbooks/` 下。每个 JSON 工作簿带整数版本号，读取 0.1.x 的旧数据时会补齐字段。编辑操作可用 `expectedVersion` 防止覆盖并发修改。版本冲突时界面收到 HTTP 409，工具收到 `version_conflict`。网关传入的 `x-pac-visitor` 用于识别修改者、评论作者和保护范围的编辑者。

最近访问记录单独保存在 `/data/recent/`。首页和日期提醒共用内存目录，只保留工作簿摘要与最近一次待发时间。重启或文件变化时，从工作簿逐个重建。协作事件按版本号同步，只有连续版本的常规值、格式、行列尺寸等操作会就地重放。版本间隙、结构调整和本机尚有未保存编辑时，重新读取服务端版本。

网关会在转发所有者的 `/ops` 保存前登记编辑通知。工作簿与最近一次可核验的编辑凭据一起原子写入。浏览和收藏保留该凭据，后续内容修改会替换或清除它。

## 本地运行

从仓库根目录执行。开发时在两个终端分别启动接口和 Vite。

```sh
npm --prefix aco/apps/sheets ci
npm --prefix aco/apps/sheets run dev:server   # 端口 3822，数据在 aco/apps/sheets/.data
npm --prefix aco/apps/sheets run dev          # 端口 5181，代理接口到 3822
```

从仓库根目录验证构建、模块测试、浏览器交互及 Office 联动。浏览器测试读取构建后的 `dist/`，使用独立临时目录和本机回环服务。默认使用本机 Chrome，也可设置 `CHROME_BIN` 指向 Chromium 可执行文件。

```sh
npm --prefix aco/apps/sheets run build
npm --prefix aco/apps/sheets test
npm --prefix aco/apps/sheets run test:browser
node --test aco/tools/office-smoke.mjs
```

本机已安装配套 Playwright WebKit 时，可再运行 `SHEETS_BROWSER=webkit npm --prefix aco/apps/sheets run test:browser`。依赖 Chromium 剪贴板授权或 CDP 模拟限速的三项测试由 Chrome 覆盖。触屏与小屏测试使用模拟视口。

### 查找公式性能复测

在仓库根目录运行 `node --expose-gc aco/apps/sheets/test/lookup-benchmark.mjs`。如需比较版本，可在命令末尾加上可信的另一份 PAC Sheets 应用目录，脚本会加载其中的 `src/shared/formula.js`。每种查找使用相同的 2 万行有序数据、50 个分散的查询键。先预热一次，再交替执行 5 轮。每轮校验结果，记录整份工作簿重算的耗时和中位数。比较时保持 Node 版本、硬件与系统负载一致。

下表记录 2026-12-26 在同一台 AMD EPYC 9354P 主机上用 Node 22.23.5 测得的中位数。数据表有三列，查找公式位于另一张工作表，使用整列引用。时间只涵盖公式计算，不含网络、文件读写或浏览器绘制。

| 每份工作簿含 50 条查找公式 | 0.2.10 | 0.3.0 开发版 |
| --- | ---: | ---: |
| XLOOKUP 升序二分 | 898.8 ms | 73.3 ms |
| XLOOKUP 默认精确匹配 | 849.9 ms | 110.7 ms |
| VLOOKUP 精确匹配 | 1,231.0 ms | 104.4 ms |
| XMATCH 升序二分 | 843.8 ms | 74.4 ms |
| MATCH 精确匹配 | 858.3 ms | 110.7 ms |

## 日期提醒

选中空白或日期单元格，点击「插入 → 日期提醒」。一个单元格可以设置一项提醒，最多 500 位收件人，备注最多 1,000 个字符。重名时逐个选择账号，手填且未识别的姓名按显示名称匹配。时间按设置时的本地时区转换为提醒时刻。跨时区修改备注或收件人会保留原定时刻和单元格数值。关闭提醒保留日期时间。

到期时，只有已打开这份工作簿的收件人会收到应用内提示。「更多 → 我的提醒」列出当前账号在本工作簿可见工作表中的待提醒和已到期事项，可搜备注、表名或地址。标为已到期仅表示已到设定时间。关闭、清空单元格或更换收件人后，列表随当前内容更新。定位不会取消隐藏或更改筛选。提醒设置对能阅读工作簿的协作者可见，公开链接不含收件人与备注。

## 保存与恢复

从「历史记录」选择自动记录或已保存版本，点击差异格，对照历史和当前内容。也可以在源表的「版本管理」中点某个版本旁的「… → 与当前版本对比」。独立版本链接仍为只读。

点「按范围还原」，选择工作表并输入地址，例如 `B2:E30`。按同一位置对照，行列变动后请确认记录仍对应。只勾选需要恢复的项，确认后可一次撤销。历史空白和公式默认跳过，勾选后可清空相应单元格或按当前数据重新计算。一次最多核对 10,000 处内容差异。现有样式、评论、验证规则和保护设置保持不变。受保护、隐藏、已筛掉、合并、透视、数组展开以及带图片、附件、链接、提醒、富文本或迷你图的格子跳过。外部取数公式、不能通过现有严格验证或不能按原意写入的公式也会跳过。工作簿或已保存版本变更时，重新核对后再提交。

编辑先在当前窗口生效。未提交操作按应用路径、工作簿、访问者和窗口区分，优先暂存在 IndexedDB，无法使用时尝试本地同步存储。多窗口通过 Web Locks 或 BroadcastChannel 协调恢复。两者均不可用时只尝试取回当前标签页先前的队列。无法核对账号时暂停本机备份。已登录账号不会接管早期未标明访问者的记录。

浏览器前进、后退、切换文件时先检查正在编辑的内容。打开同一个单元格编辑后，若协作者修改该格，提交时可对照双方的内容再决定。服务端已收到的同格改动不会被旧窗口自动重放覆盖。

断线时保留尚未收到确认的操作。网络恢复后，客户端核对已提交结果和工作簿版本，按单次操作边界分批保存。请求正文上限为 20 MiB。遇到冲突时，撤销、剪切、移位等操作会先比对受影响数据，避免覆盖他人的更新。

无法安全重放的操作会出现在顶栏的「本地记录」中。可搜索和比较单元格，确认后逐格采用本地值并保留当前格式。公式默认按文字恢复，勾选作为公式写入后才会计算。结构变更只显示摘要。删除本地记录不会修改工作簿。

重开时仍需能读取工作簿。记录仅留在当前浏览器，清除站点数据可能丢失记录。浏览器禁用存储或空间不足时，请在关闭窗口前恢复网络并检查保存状态。若显示「记录未备份」，可在记录面板重试。

## 镜像

从仓库根目录构建和运行。

```sh
docker build --build-context sdk=aco/app-sdk -t pac/sheets:dev aco/apps/sheets
docker run --rm -p 127.0.0.1:3823:8080 -v pac-sheets-data:/data pac/sheets:dev
```

清单在 `pac-app.json`，格式见 `shared/pac-contracts` 的 `AppManifest`。
