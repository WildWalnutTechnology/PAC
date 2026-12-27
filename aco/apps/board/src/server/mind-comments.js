import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { VersionedStore, visitorLabel } from "@t3tools/pac-app-sdk";
import { findDeep, isMindRoot } from "@t3tools/pac-mindmap/edits";
import { badInput } from "@t3tools/pac-mindmap/tree";

// Discussion has its own revisions. Undoing a rename, moving a branch, or
// replacing a drawing must never rewind somebody else's replies.
export async function mindComments(dir, getBoard) {
  const store = await new VersionedStore(join(dir, "mind-comments")).init();
  return {
    remove: (id) => store.remove(id),
    async read(id) {
      await getBoard(id);
      return await store.read(id) ?? { version: 0, threads: [] };
    },
    async update(id, body, visitor) {
      const { expectedVersion, rootId, topicId, resolved } = body;
      if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0) badInput("请提供评论版本");
      if (typeof topicId !== "string" || typeof rootId !== "string") badInput("请先选择主题");
      const text = typeof body.text === "string" ? body.text.trim() : "";
      const reply = resolved === undefined;
      if (reply ? !text || text.length > 2000 : typeof resolved !== "boolean" || body.text !== undefined) {
        badInput("请填写 1 至 2000 字的评论，或单独设置解决状态");
      }
      return store.write(id, expectedVersion, async (current) => {
        const board = await getBoard(id);
        const root = board.children.find((node) => isMindRoot(node) && node.id === rootId);
        if (!root || !findDeep([root], topicId)) badInput("主题已不存在，请刷新画板");
        const threads = current?.threads ?? [];
        let thread = threads.find((t) => t.rootId === rootId && t.topicId === topicId);
        if (reply) {
          if (!thread) {
            thread = { rootId, topicId, messages: [] };
            threads.push(thread);
          }
          thread.messages.push({
            id: randomUUID(), author: visitorLabel(visitor), text, createdAt: new Date().toISOString(),
          });
          thread.resolved = false;
        } else {
          if (!thread) badInput("找不到这条讨论");
          thread.resolved = resolved;
        }
        if (Buffer.byteLength(JSON.stringify(threads)) > 5 * 1024 * 1024) badInput("此画板的评论已达容量上限");
        return { threads };
      });
    },
  };
}
