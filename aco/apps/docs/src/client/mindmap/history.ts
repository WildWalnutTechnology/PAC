import { ui } from "../i18n.js";
import { useEffect, useLayoutEffect, useReducer, useState } from "react";
import type { NodeViewProps } from "@tiptap/react";
import { yUndoPluginKey } from "@tiptap/y-tiptap";
import { mindLineage, withMindEdit } from "../../shared/mindnotes.js";
import { MindChanges } from "./changes.js";
import type { RecoveredText } from "@t3tools/pac-mindmap/merge";
import { pruneRelations } from "@t3tools/pac-mindmap/relations";
import { toast } from "../ui.js";
import { getRoot, withinBudget, type Topic } from "./model.js";

const mapEdit = Symbol("mapEdit");
type Guard = { id: string; field: "height" | "data"; before: unknown; after: unknown };

// 沿用文档的 Yjs 撤销栈。脑图工具只允许撤销栈顶且属于本块的操作，不能误删上一段正文。
export function useMapHistory({ editor, getPos, updateAttributes, node }: NodeViewProps, root: Topic) {
  const [changes] = useState(() => new MindChanges());
  const [recovered, setRecovered] = useState<RecoveredText[]>([]);
  const manager = yUndoPluginKey.getState(editor.state)?.undoManager;
  const id: string = node.attrs["block-id"] ?? root.id;
  const [, refresh] = useReducer((count: number) => count + 1, 0);
  // A foreign replacement may leave an obsolete Yjs stack item. A blind undo
  // can skip that item and undo an entirely unrelated paragraph instead.
  function available(redo: boolean, attrs = node.attrs) {
    const stack = redo ? manager?.redoStack : manager?.undoStack;
    const guard: Guard | undefined = stack?.at(-1)?.meta.get(mapEdit);
    if (!guard || guard.id !== id) return false;
    const value = guard.field === "height" ? attrs.height : mindLineage(attrs.data)[0];
    return value === (redo ? guard.before : guard.after);
  }
  const canUndo = available(false);
  const canRedo = available(true);
  useEffect(() => {
    if (!manager) return;
    function popped({ stackItem, type }: { stackItem: { meta: Map<unknown, unknown> }; type: "undo" | "redo" }) {
      const guard = stackItem.meta.get(mapEdit) as Guard | undefined;
      if (!manager || guard?.id !== id) return;
      const next = type === "undo" ? manager.redoStack : manager.undoStack;
      next.at(-1)?.meta.set(mapEdit, guard);
      refresh();
    }
    const sync = () => {
      if (canUndo !== available(false) || canRedo !== available(true)) refresh();
    };
    manager.on("stack-item-popped", popped);
    manager.on("stack-item-added", sync);
    manager.on("stack-cleared", sync);
    return () => {
      manager.off("stack-item-popped", popped);
      manager.off("stack-item-added", sync);
      manager.off("stack-cleared", sync);
    };
  }, [manager, id, canUndo, canRedo, node.attrs]);

  function currentBlock() {
    if (editor.isDestroyed || !editor.isEditable) return;
    const pos = getPos();
    if (typeof pos !== "number") return;
    const active = editor.state.doc.nodeAt(pos);
    if (active?.type.name === "boardBlock" && active.attrs.mode === "mindmap") return active;
  }

  function apply(update: (root: Topic) => Topic, height?: number) {
    const active = currentBlock();
    if (!active) return false;
    const current = getRoot(active.attrs.data);
    if (!current || current.id !== root.id) return false;
    const changed = update(current);
    if (height === undefined && changed === current) return false;
    const next = changed === current ? current : pruneRelations(changed) as Topic;
    if (!getRoot({ children: [next] }) || !withinBudget(next)) {
      toast(ui("导图过大，请减少层级或图片后重试"), "info");
      return false;
    }
    manager?.stopCapturing();
    const previous = manager?.undoStack.at(-1);
    let guard: Guard;
    if (height === undefined) {
      const data = withMindEdit(active.attrs.data, next);
      guard = { id, field: "data", before: mindLineage(active.attrs.data)[0], after: mindLineage(data)[0] };
      changes.record(active.attrs.data, current, data, next);
      updateAttributes({ data });
    } else {
      guard = { id, field: "height", before: active.attrs.height, after: height };
      updateAttributes({ height });
    }
    const added = manager?.undoStack.at(-1);
    if (added && added !== previous) added.meta.set(mapEdit, guard);
    manager?.stopCapturing();
    refresh();
    return true;
  }

  // Yjs resolves simultaneous writes of a single attribute as one value. If
  // our version lost, reapply only independent edits on top of the winner.
  const incoming = editor.isEditable ? changes.preview(node.attrs.data, root) : undefined;
  useLayoutEffect(() => {
    if (editor.isEditable) changes.observe(node.attrs.data, root);
  }, [changes, editor, node.attrs.data, root]);
  useEffect(() => {
    // A queued React render may be behind Yjs. Don't consume a pending
    // replay against an intermediate revision that can no longer be written.
    if (!incoming || currentBlock()?.attrs.data !== node.attrs.data || !changes.accept(incoming)) return;
    const { merged, failed } = incoming;
    if (incoming.drafts) setRecovered((old) => old.concat(incoming.drafts!));
    if (failed) toast(ui("并发修改未能合并，请检查导图内容"), "error");
    if (merged && !apply((current) => current === root ? merged : current)) refresh();
  }, [root, changes, node.attrs.data, incoming]);

  function undo(redo = false) {
    if (!editor.isEditable || editor.isDestroyed) return;
    const pos = getPos();
    const active = typeof pos === "number" && editor.state.doc.nodeAt(pos);
    if (!active || active.type.name !== "boardBlock" || !available(redo, active.attrs)) return;
    if (redo) editor.commands.redo();
    else editor.commands.undo();
  }
  return { root: incoming?.merged ?? root, apply, canUndo, canRedo, undo, recovered,
    acknowledge: () => setRecovered((old) => old.slice(recovered.length)) };
}
