// 访问者 = SDK 的 readVisitor，再补上 PAC 附带的 agent（会话 / Bot 跑在哪个 Harness 上）。
// SDK 目前不透传 agent，这里直接读 x-pac-visitor 头；SDK 将来透传了就直接用它的。

import { readVisitor, VISITOR_HEADER } from "@t3tools/pac-app-sdk";

function rawHeader(source) {
  let raw = source;
  if (source && typeof source === "object") {
    const headers = "headers" in source && source.headers ? source.headers : source;
    raw = typeof headers.get === "function" ? headers.get(VISITOR_HEADER) : headers[VISITOR_HEADER];
  }
  if (Array.isArray(raw)) raw = raw[0];
  if (typeof raw !== "string" || raw.trim() === "") return null;
  try {
    return JSON.parse(raw);
  } catch {
    try {
      return JSON.parse(Buffer.from(raw, "base64").toString("utf8"));
    } catch {
      return null;
    }
  }
}

function readAgent(agent) {
  if (!agent || typeof agent !== "object") return undefined;
  const { driver, instanceId, name } = agent;
  if (typeof driver !== "string" || driver === "" || driver.length > 64) return undefined;
  return {
    driver,
    instanceId: typeof instanceId === "string" && instanceId !== "" ? instanceId.slice(0, 128) : driver,
    ...(typeof name === "string" && name !== "" ? { name: name.slice(0, 64) } : {}),
  };
}

export function withAgent(visitor, source) {
  if (!visitor || visitor.kind === "user" || visitor.agent) return visitor;
  const agent = readAgent(rawHeader(source)?.agent);
  return agent ? { ...visitor, agent } : visitor;
}

// 组织外的访客（通过「互联网上获得链接的人」分享链接进来）：SDK 只认 user / thread / bot，
// 这里另外认 kind "guest"。guest 只能读到对外分享的文档，只能提交访问密码，其余写操作都被拒绝。
function readGuest(source) {
  const raw = rawHeader(source);
  if (!raw || raw.kind !== "guest" || typeof raw.id !== "string" || !raw.id.trim()) return null;
  const label = typeof raw.label === "string" && raw.label !== "" ? raw.label : "访客";
  return { kind: "guest", id: raw.id.slice(0, 128), label: label.slice(0, 64) };
}

export function readDocsVisitor(source) {
  return withAgent(readVisitor(source), source) ?? readGuest(source);
}
