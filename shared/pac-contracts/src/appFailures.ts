// These diagnostics are persisted on the cloud computer, including by older
// versions of ACO. Do not change them when the visitor switches languages.
export const APP_FAILURES = {
  update: "这个应用版本太旧，当前系统已不再支持。请在应用中心更新后再打开。",
  isolation: "这个应用选择了不联网，但当前无法建立隔离网络。为保留该设置，应用未启动。",
  interrupted: "The install was interrupted.",
  stop: "Could not verify idle app stop.",
  timeout: "App did not become healthy in {0}s ({1}).",
  snapshot: "未能保存升级快照，也未能重新启动 {0}：{1}",
  rollback: "升级失败，退回也没成功：{0}",
} as const;

// Only recognize complete messages emitted by ACO. An arbitrary diagnostic,
// including braces in a path or another service's error, must stay literal.
export function appFailureTemplate(text: string) {
  const { update, isolation, interrupted, stop, timeout, snapshot, rollback } = APP_FAILURES;
  if (text === update || text === isolation || text === interrupted || text === stop)
    return { key: text, values: [] } as const;
  const health = /^App did not become healthy in (\d+)s \((.*)\)\.$/su.exec(text);
  if (health) return { key: timeout, values: [health[1]!, health[2]!] } as const;
  const saved = /^未能保存升级快照，也未能重新启动 ([^：\r\n]+)：(.*)$/su.exec(text);
  if (saved) return { key: snapshot, values: [saved[1]!, saved[2]!] } as const;
  const failed = /^升级失败，退回也没成功：(.*)$/su.exec(text);
  if (failed) return { key: rollback, values: [failed[1]!] } as const;
  return undefined;
}
