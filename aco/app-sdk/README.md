# @t3tools/pac-app-sdk

写 PAC 应用用的库。`aco/apps/` 里的应用和第三方应用都可以用。零运行时依赖，Node 20 以上，纯 ESM（`src/index.js` 加 `src/index.d.ts`），不用构建，直接拷进镜像。

[本地应用与构建说明](../apps/README.md)

## 三件事

| 能力           | 用法                                                                                                                                                                         |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 读访问者       | `readVisitor(req)` 读应用网关附上的 `x-pac-visitor` 请求头，得到 `{ kind: "user" \| "thread" \| "bot", id, label }`。没有或格式不对时返回 `null`                             |
| MCP 端点       | `createMcpServer({ name, version, tools })` 得到 `handle(req, res)`，挂到 `/mcp`。支持 `initialize`、`ping`、`tools/list`、`tools/call` 和通知，Streamable HTTP，响应是 JSON |
| 带版本号的写入 | `new VersionedStore(dir)`：每个文档一个 JSON 文件，带整数 `version`。`write(key, expectedVersion, update)` 版本不对时抛 `VersionConflictError`，里面带最新版本和最新内容     |

另外有几个小工具：`readJsonBody`、`sendJson`、`createSseHub`（界面实时刷新用）。

### 浏览器端桥接（`@t3tools/pac-app-sdk/browser`）

`createPacAppBridge({ appId, debounceMs })` 为内嵌在 PAC 桌面和对话右侧栏中的前端提供零依赖 `postMessage` 桥接：

- `announceReady({ navigate: true })`：通知宿主支持无刷新原地切换目标文档；
- `onNavigate(target => ...)`：接收宿主发来的 `pac.app.navigate`；
- `reportContext({ target, title, page, selection })`：防抖上报当前打开对象与选区，注入到 Agent 的 `<active_pac_space>` 上下文；
- `askAgent({ prompt, target, title, selection })`：一键将当前画布选区交给对话中的 Agent；
- `requestExternalMcp()`：打开 PAC 的「连接外部 Agent（MCP）」弹窗。

## 按动作声明能力

每个 MCP 工具可在 `pac-app.json` 的 `permissions` 中声明操作对象、读写副作用、版本要求、预览、回执字段和撤销工具。将同一份 `permissions` 传给 `createMcpServer`，SDK 会核对入参及预览、撤销工具，并在 `tools/list` 的 `_meta["pac/action"]` 中返回声明。ACO 仅在清单和实际工具一致时，通过 `pac_tools_describe` 的 `action` 展示能力。缺少声明的旧工具按能力未知处理。声明不会授予工具或数据访问权。

| 字段                            | 含义                                                                                                     |
| ------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `effect`、`approval`            | 保留现有读写和审批策略。可用 `action.userOnly: true` 将操作限于用户                                      |
| `action.version`                | `none` 无版本保护，`optional` 支持按需核对，`required` 所有人必填，`agent-required` 仅已确认的用户可省略 |
| `action.versionFields`          | 除 `none` 外，列出真实入参名。SDK 拦截缺失的必填版本，应用须在提交时对照最新内容                         |
| `action.preview`、`action.undo` | 填同应用内真实的只读预览工具名或写入撤销工具名，无此能力填 `false`。有历史记录不代表能精确撤销           |
| `action.receipt`                | 成功时可核验的返回字段。需要持久审计或幂等时，应用另行实现并验证                                         |

## 带版本的笔记写入

示例中的 `permissions` 对应清单的同名字段。首次写入传 `expectedVersion: 0`，更新已有笔记传上次读取的版本。

```js
import { createServer } from "node:http";
import { createMcpServer, VersionedStore, readVisitor } from "@t3tools/pac-app-sdk";

const store = await new VersionedStore("/data/notes").init();
const mcp = createMcpServer({
  name: "notes",
  version: "1.0.0",
  permissions: {
    "note.write": {
      effect: "write",
      approval: "by-policy",
      action: {
        object: "note",
        version: "required",
        versionFields: ["expectedVersion"],
        preview: false,
        receipt: ["version", "updatedAt"],
        undo: false,
      },
    },
  },
  tools: [
    {
      name: "note.write",
      description: "写一条笔记",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string" },
          text: { type: "string" },
          expectedVersion: { type: "integer" },
        },
        required: ["id", "text", "expectedVersion"],
      },
      handler: ({ id, text, expectedVersion }, { visitor }) =>
        store.write(id, expectedVersion, () => ({ text }), { updatedBy: visitor ?? undefined }),
    },
  ],
});

createServer((req, res) => {
  if (req.url === "/mcp") return mcp.handle(req, res);
  res.end(`你好，${readVisitor(req)?.label ?? "访客"}`);
}).listen(8080);
```

工具抛出 `VersionConflictError` 时，`tools/call` 返回 `isError: true`，`structuredContent` 里是 `{ error: "version_conflict", expectedVersion, latestVersion, latest }`，会话重读后再提交。

## 把当前选区带入草稿

嵌入 PAC App 的页面可以从 `@t3tools/pac-app-sdk/browser` 导入 `createPacAppBridge`。表格示例见 `../apps/sheets/src/client/App.tsx` 和 `Editor.tsx`。`reportContext` 只报告当前可共享的资源，离开时发送空对象。`askAgent` 由用户点击触发，交给可编辑的草稿。`target` 使用工作簿 ID，`selection` 中用 `kind: "range"`、`sheetId`、`ids`（最多 50 个 A1 范围）及 `revision` 标识已保存的选区。不要传单元格值、登录票据或密钥。Agent 写入时仍需使用工具的 `expectedVersion` 校验。

文档的 `document-blocks` 选区只包含顶层块 ID 和 `doc.read` 使用的正文 SHA-256 版本。没有选中文字时引用光标所在块。日历的 `calendar-event` 选区只包含已保存的日程 ID 与数字版本，`events.list` 按 `id` 可精确读取。用户点击后才把引用交给可编辑草稿。页面卸载前必须立即清空上下文时，初始化桥接使用 `debounceMs: 0`，再调用 `reportContext({})` 和 `dispose()`。

## 从文档打开来源

在用户点击处理函数中调用 `bridge.openSource({ appId: "pac.sheets", id: "book1", sheetId: "sheet1", range: "A1:C4", revision: 4 })`。SDK 仅在用户激活期间发送 `pac:open-source`。目标限于 PAC Docs、Sheets 和 Calendar 的内部对象 ID，范围需提供工作表 ID。返回 `true` 仅表示已发出请求。宿主还需校验窗口、来源和访问权限，并标明当前版本能否与引用核对。禁止把自由 URL、凭证或正文附在引用中。

## 测试

```sh
node --test aco/app-sdk/test/*.test.js
```

## 在镜像里用

应用的 Dockerfile 用具名构建上下文把它拷进 `node_modules`，见 `aco/apps/sheets/Dockerfile`：

```sh
docker build --build-context sdk=aco/app-sdk -t pac/sheets aco/apps/sheets
```
