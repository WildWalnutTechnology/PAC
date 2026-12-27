# 日历（pac.calendar）

> 以下是应用接口与开发说明。使用自部署版时，先阅读[本地安装、访问边界和可用功能](../README.md)。

你和 Agent 共用的日程。一个容器：网页界面、给界面用的 JSON 接口、SSE 推送、`/healthz` 和 MCP 端点。

- **数据**：每条日程是数据卷里 `events/<id>.json` 一个文件，带自己的 `version`。
- **带版本号的写入**：改和删都要带上次读到的 `expectedVersion`。版本对不上返回 409 `version_conflict` 和这条日程的最新内容（方案 6.11）。
- **给 Agent 的工具**：`events.list`（按 `id` 精确读取，或按时间段，默认今天起 30 天）、`events.create`、`events.update`（只改给出的字段，`null` 清空）、`events.delete`。
- **桌面的「接下来」**：运行时的 `GET /pac/desktop/agenda` 经 `events.list` 读接下来的日程，和 Bot 的下一次定时运行排在一起。
- **编辑通知**只覆盖所有者在界面新建、修改的日程。存在订阅时，网关为新日程预留 ID，应用将编辑凭据和日程一起原子保存。对账时只核验当前凭据，已修改或取消的日程不会凭旧版本补发。

## 接口

| 方法和路径 | 说明 |
|---|---|
| `GET /api/events?from=&to=` | 时间段内的日程 |
| `POST /api/events` | 新建：`{ title, start, end?, allDay?, location?, notes? }` |
| `PATCH /api/events/:id` | 修改：`{ expectedVersion, ...要改的字段 }` |
| `DELETE /api/events/:id?expectedVersion=` | 删除 |
| `GET /api/stream` | SSE：`created` / `updated` / `deleted` |

时间用 ISO 写法；全天日程的 `start` / `end` 写日期 `2026-11-16`。

## 开发

`npm install && npm run dev`（数据在 `./.data`），测试 `node --test test/*.test.js`。
