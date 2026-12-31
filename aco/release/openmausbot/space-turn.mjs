// Loaded only in the paired Home process. The engine and browser cannot select
// a project or assert that a Bot is a supervisor.
import * as NodeCrypto from "node:crypto";

const pending = new Map();
const type = "pac-space-turn";
if (process.env.PAC_OMB_SPACE_TURNS === "1" && process.send) {
  process.on("message", (msg) => {
    if (msg?.type === type) pending.get(msg.id)?.(msg.context);
  });
  process.once("disconnect", () => {
    for (const finish of pending.values()) finish(null);
  });
}

export async function spaceTurn(botId, thread) {
  if (process.env.PAC_OMB_SPACE_TURNS !== "1") return { text: "", supervisor: false };
  const context = await new Promise((resolve) => {
    if (!process.connected || !process.send) return resolve(null);
    const id = NodeCrypto.randomUUID();
    function finish(value) {
      clearTimeout(timer);
      pending.delete(id);
      resolve(value);
    }
    const timer = setTimeout(() => finish(null), 8000);
    pending.set(id, finish);
    try {
      process.send({ type, id, botId, thread }, (error) => {
        if (error) finish(null);
      });
    } catch {
      finish(null);
    }
  });
  if (typeof context?.text !== "string" || typeof context.supervisor !== "boolean")
    throw new Error("无法核对 Space 会话，请重试。");
  return { text: context.text ? "\n\n" + context.text : "", supervisor: context.supervisor };
}
