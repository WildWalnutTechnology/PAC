# Community workspace analytics

The browser and the PAC Community desktop client load the same workspace from ACO. Both use `surface = web` and `distribution = community`. Each desktop server entry has its own session and reporting preference. The local server picker does not report.

**Production builds enable PostHog product analytics by default for new browsers.**
PAC receives usage events through its PostHog project in the United States.
This feature is separate from ACO server telemetry and model-provider logs.

## Turn it off

On the first connected workspace, choose **Turn off analytics** in the notice.
At any time, open **Settings → Data & privacy → Usage data** and switch off
**Allow PostHog analytics on this device**. No feature depends on reporting.

The choice applies to this browser profile and site origin. Turning analytics off
replaces the random ID with `off` under `pac:analytics:v1:web` in local storage.
It stops new events and discards pending measurements. Events already sent are
unaffected. Turning it back on creates a fresh ID. Clearing all site data removes
the preference too. An older workspace visit without an ID keeps analytics off.

A managed workspace with `limits.telemetry: false`, Do Not Track, or Global
Privacy Control blocks reporting. If local storage is inaccessible, the client
does not report. Administrators can disable the integration for everyone by
setting `VITE_PAC_POSTHOG_TOKEN=` to an explicit empty string **when building**
the web client. Rebuild and serve the new assets. Development builds have no
default token. A custom US PostHog project requires its public project token,
never a personal API key.

## What leaves the browser

The [event definitions](./src/index.ts) restrict page categories, feature actions
and outcomes to fixed names. Each event includes its time, a random event UUID,
a random browser ID, client and SDK metadata, and the version when available.
Some operations include elapsed milliseconds and a result of `success`, `failure`
or `cancelled`. The [workspace binding](../../clients/web/src/pac/WorkspaceAnalytics.tsx)
checks the authenticated workspace and its policy before reporting.

The [stateless SDK adapter](./src/posthog.ts) sends requests directly to
`https://us.i.posthog.com` without credentials or a referrer. PostHog can see
network metadata such as IP address, user agent and origin. The event payload
excludes account IDs, workspace IDs, URLs, prompts, chats, file names and contents,
terminal output and secrets. Automatic capture, session replay, person profiles
and GeoIP enrichment are disabled.

## Verify the integration

After installing dependencies, run `node --test checks/analytics.test.mjs` from
the repository root. The tests intercept the actual SDK request with a dummy
token. They check the destination, allowed fields, default behavior, withdrawal,
cross-tab changes and privacy controls without sending events to a live project.

With access to the receiving project, run [web-usage.sql](./web-usage.sql) in
the PostHog SQL editor. It filters the last 30 days to `surface = web` and
`distribution = community`. To compare versions, filter `properties.app_version`
in the `activity` query so the denominator uses the same version.

Each row counts occurrences and distinct browser IDs for one action or result.
The denominator includes active workspaces and excludes connection-only events.
For example, `pac_bot_send_started` counts attempts. A successful `pac_bot_send`
means the submission was accepted. It says nothing about the quality or completion
of the reply. Multiple devices, cleared storage and opt-outs affect these counts.

## 中文说明

桌面端与浏览器都加载 ACO 提供的同一个工作区，统计时均归入 web。每条本机服务器连接独立保存选择，添加服务器的本地页面不发事件。社区版工作区的正式构建在新浏览器中默认开启 PostHog 产品分析。首次连接工作区后，可在通知中选择「关闭产品分析」，也可以随时进入「设置 → 数据与隐私 → 使用数据」，关闭「允许在此设备上使用 PostHog 产品分析」。关闭后会删除本地随机标识并停止上报，已发送的事件会保留。选择按浏览器和站点保存，清除站点数据也会清除该选择。旧版工作区保留访问记录但没有授权标识时，继续保持关闭。

PAC 通过美国的 PostHog 接收页面类别、操作、结果、时间、耗时、版本及随机标识。请求会暴露 IP 地址、浏览器信息和站点来源。事件不含客户账户、工作区标识、完整网址、聊天、提示词、文件名、文件内容、终端输出或密钥，不录屏。浏览器的 DNT、GPC 和工作区停用策略均优先。管理员可在构建前将 `VITE_PAC_POSTHOG_TOKEN` 显式设为空字符串，重新构建并部署网页客户端后统一停用。

查询使用 [web-usage.sql](./web-usage.sql)，按 `surface = web` 和 `distribution = community` 区分社区版。结果按随机浏览器标识去重，无法直接代表账户数。发起、受理和最终完成须按相应事件分别判断。
