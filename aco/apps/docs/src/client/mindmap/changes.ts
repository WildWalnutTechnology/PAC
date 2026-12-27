import { mergeMind, same, type RecoveredText } from "@t3tools/pac-mindmap/merge";
import { topicIndex } from "@t3tools/pac-mindmap/relations";
import { mindLineage } from "../../shared/mindnotes.js";
import { label, type Topic } from "./model.ts";

type Pending = { base: string; root: Topic; first: string };
type Edit = { id: string; root: Topic; lineage: string[]; local: string; pending?: Pending };
type Incoming = { revision: string; merged?: Topic; accepted?: Edit; failed?: boolean; drafts?: RecoveredText[] };

// With no verifiable common ancestor, preserve only our changed text in
// this editor. Replaying the old tree could undo a later remote edit.
function recoverText(base: Topic, local: Topic, remote: Topic) {
  const before = topicIndex(base), after = topicIndex(remote);
  const drafts: RecoveredText[] = [];
  for (const [id, item] of topicIndex(local)) {
    const old = before.get(id), other = after.get(id);
    const text = label(item);
    const { description, link, references } = item.pacNote ?? {};
    const titleChanged = (!old || label(old) !== text) && (!other || label(other) !== text);
    if (titleChanged ||
        (description && description !== old?.pacNote?.description && description !== other?.pacNote?.description) ||
        (link && link !== old?.pacNote?.link && link !== other?.pacNote?.link)) {
      drafts.push({ rootId: local.id, id, text, description, link, references });
    }
  }
  return drafts;
}

// Only replay changes on our own side of a known fork. The Yjs winner takes
// precedence for competing edits to the same field, including deletions.
export class MindChanges {
  private mine?: Edit;
  private bases = new Map<string, Topic>();

  // A collaborator can write between opening the document and our first
  // keystroke. Remember what we actually saw, including both sides of a merge.
  observe(data: unknown, root: Topic) {
    const [id] = mindLineage(data);
    this.bases.set(id, root);
    if (this.bases.size > 16) this.bases.delete(this.bases.keys().next().value!);
  }

  record(previous: unknown, current: Topic, data: unknown, next: Topic) {
    const lineage = mindLineage(data);
    // After replaying A onto B, a third concurrent winner C can still arrive.
    // Keep the common ancestor of A, B and C, not just the snapshot of B.
    this.observe(previous, current);
    this.observe(data, next);
    // Keep one extra snapshot for a long uninterrupted run of local edits.
    // The shared lineage and the rolling cache can both drop its starting id.
    const pending = this.mine?.id === lineage[1] ? this.mine?.pending : undefined;
    this.mine = {
      id: lineage[0], root: next, lineage, local: lineage[0],
      pending: pending ?? { base: lineage[1], root: current, first: lineage[0] },
    };
  }

  // React can render an incoming attribute before the effect writes the merge.
  // Preview the same tree so a newly inserted topic never unmounts mid-input.
  preview(data: unknown, remote: Topic): Incoming | undefined {
    const mine = this.mine;
    if (!mine) return;
    const incoming: string[] = mindLineage(data);
    if (incoming[0] === mine.id) return;
    const result: Incoming = { revision: mine.id };
    const { pending } = mine;
    if (remote.id !== mine.root.id || mine.lineage.includes(incoming[0]) ||
        incoming[0] === pending?.base || incoming[0] === pending?.first) return result;
    if (incoming.includes(mine.id)) {
      // An acknowledgement may itself lose to another writer. Track its
      // latest value only while our edit is still in the short ancestry.
      if (incoming.includes(mine.local)) {
        result.accepted = { id: incoming[0], root: remote, lineage: incoming, local: mine.local };
      }
      return result;
    }
    const ancestor = incoming.find((id) => mine.lineage.includes(id) && this.bases.has(id));
    let base = ancestor && this.bases.get(ancestor);
    // An editor who saw the beginning of this run may have intentionally
    // changed our early edits. Never replay those from the older baseline.
    if (!base && pending && incoming.includes(pending.base) && !incoming.includes(pending.first)) {
      base = pending.root;
    }
    if (!base || base.id !== remote.id) {
      if (pending) {
        const drafts = recoverText(pending.root, mine.root, remote);
        if (drafts.length) result.drafts = drafts;
      }
      return result;
    }
    try {
      const drafts: RecoveredText[] = [];
      const merged = mergeMind(base, remote, mine.root, [...this.bases.values()], { drafts, losingSide: "remote" });
      if (drafts.length) result.drafts = drafts;
      if (!same(merged, remote)) result.merged = merged as Topic;
    } catch {
      result.failed = true;
    }
    return result;
  }

  accept(incoming: Incoming) {
    if (this.mine?.id !== incoming.revision) return false;
    this.mine = incoming.accepted;
    return true;
  }
}
