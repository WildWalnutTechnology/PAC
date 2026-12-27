// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- Node IPC in the standalone Bot child.
import * as NodeCrypto from "node:crypto";

export type VaultAccess = "deny" | "ask" | "allow";

// The ACO parent owns the current Bot identity, tool grants and approval policy.
// No credentials cross IPC. A permission is for one operation and is never cached.
const pending = new Map<string, (access: VaultAccess) => void>();
if (process.send) {
  process.on("message", (message: unknown) => {
    if (!message || typeof message !== "object") return;
    const { type, id, access } = message as Record<string, unknown>;
    if (type !== "pac-vault-access" || typeof id !== "string") return;
    pending.get(id)?.(access === "allow" || access === "ask" ? access : "deny");
  });
  process.once("disconnect", () => {
    for (const finish of pending.values()) finish("deny");
  });
}

export function vaultAccess(botId: string): Promise<VaultAccess> {
  return new Promise((resolve) => {
    if (!process.send || !process.connected) return resolve("deny");
    const id = NodeCrypto.randomUUID();
    const finish = (access: VaultAccess) => {
      clearTimeout(timer);
      pending.delete(id);
      resolve(access);
    };
    const timer = setTimeout(() => finish("deny"), 3000);
    pending.set(id, finish);
    try {
      process.send({ type: "pac-vault-access", id, botId }, (error) => {
        if (error) finish("deny");
      });
    } catch {
      finish("deny");
    }
  });
}
