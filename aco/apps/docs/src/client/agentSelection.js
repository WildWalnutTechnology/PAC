// Use the same Yjs -> ProseMirror conversion as DocsService.readDoc. The host receives only
// saved references. Sending them to a conversation requires a separate explicit user action.
import { yXmlFragmentToProseMirrorRootNode } from "y-prosemirror";
import { schema } from "../shared/schema.js";
import { listBlocks } from "../shared/blocks.js";
import { discussionSnapshot } from "../shared/comments.js";

function savedDocument(provider) {
  if (!provider.isSynced || provider.unsyncedChanges || !globalThis.crypto?.subtle) return null;
  const fragment = provider.document.getXmlFragment("default");
  return yXmlFragmentToProseMirrorRootNode(fragment, schema());
}

async function digest(value) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const hash = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function documentRevision(provider) {
  const doc = savedDocument(provider);
  return doc && digest(doc.toJSON());
}

// 与服务端 commentsRevision 同一排序和序列化规则。私有评论不在这份共享 Map 里。
export async function discussionRevision(provider, threadId) {
  if (!provider.isSynced || provider.unsyncedChanges || !globalThis.crypto?.subtle) return null;
  const map = provider.document.getMap("comments");
  const thread = map.get(threadId);
  if (!thread || thread.private || threadId.startsWith("p-")) return null;
  const revision = await digest(discussionSnapshot(map));
  return map.get(threadId) === thread ? revision : null;
}

export async function documentSelection(provider, from, to) {
  const doc = savedDocument(provider);
  if (!doc) return null;
  if (from < 0 || to < from || to > doc.content.size) return null;
  const blocks = listBlocks(doc);
  const ids = blocks.filter(({ node, pos }) =>
    pos < Math.max(to, from + 1) && pos + node.nodeSize > from,
  ).map(({ id }) => id);
  if (!ids.length || ids.length > 50 || ids.some((id) => !id || id.length > 256)) return null;
  const selected = new Set(ids);
  if (selected.size !== ids.length || blocks.filter((b) => selected.has(b.id)).length !== ids.length) return null;
  return { kind: "document-blocks", ids, revision: await digest(doc.toJSON()) };
}
