// 文档里记下的“谁”：创建者、最近修改者、评论作者、历史版本作者、点赞。
// 会话和 Bot 还记下它跑在哪个 Harness 上（agent.driver：claudeAgent / codex / …），
// 界面据此显示 Claude、Codex 等的标志和 “Claude Code” 这类标签。

export function who(visitor) {
  if (!visitor) return null;
  const out = { kind: visitor.kind, id: visitor.id, label: visitor.label };
  const agent = visitor.agent;
  if (visitor.kind !== "user" && agent && typeof agent.driver === "string" && agent.driver) {
    out.agent = {
      driver: agent.driver,
      ...(agent.instanceId ? { instanceId: agent.instanceId } : {}),
      ...(agent.name ? { name: agent.name } : {}),
    };
  }
  return out;
}
