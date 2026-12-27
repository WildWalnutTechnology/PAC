import React, { useContext, useEffect, useState } from "react";
import { NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import { MindEditor, type MindHost } from "@t3tools/pac-mindmap";
import { activateThread, BOARD_FOCUS_EVENT, requestBoardComment, useBoardThreads } from "../boardComments.js";
import { appLinkText, blockAnchor } from "../../shared/links.js";
import { browserLink } from "../documentLinks.js";
import { mayTransferMap } from "../clipboard.js";
import { toast } from "../ui.js";
import { useMindPresence } from "./presence.js";
import { MindReferences } from "./references.js";
import { useMapHistory } from "./history.js";
import { label, type Topic } from "./model.js";

export function MindMapView({ props, root, readOnly, openBoard }: {
  props: NodeViewProps; root: Topic; readOnly: boolean; openBoard: () => void;
}) {
  const { editor } = props;
  const references = useContext(MindReferences);
  const blockId: string = props.node.attrs["block-id"] ?? "";
  const presence = useMindPresence(blockId, root.id);
  const docId = editor.isDestroyed ? undefined : editor.view.dom.dataset.editor;
  const [liveHeight, setLiveHeight] = useState<number | null>(null);
  const [target, setTarget] = useState<{ id: string; rev: number }>();
  const height = liveHeight ?? Math.max(280, Math.min(1000, Number(props.node.attrs.height) || 460));
  const history = useMapHistory(props, root);
  const { threads, activeId } = useBoardThreads();
  const pins: NonNullable<MindHost["pins"]> = new Map();
  for (const thread of threads) {
    if (!blockId || thread.blockId !== blockId || !thread.elementId || thread.resolved || thread.private) continue;
    const ids = [...(pins.get(thread.elementId)?.ids ?? []), thread.id];
    pins.set(thread.elementId, {
      count: ids.length, ids, active: !!activeId && ids.includes(activeId), open: () => activateThread(thread.id),
    });
  }
  useEffect(() => {
    const focus = (event: Event) => {
      const detail = (event as CustomEvent<{ blockId: string; elementId: string }>).detail;
      if (blockId && detail?.blockId === blockId && detail.elementId) {
        setTarget((previous) => ({ id: detail.elementId, rev: (previous?.rev ?? 0) + 1 }));
      }
    };
    window.addEventListener(BOARD_FOCUS_EVENT, focus);
    return () => window.removeEventListener(BOARD_FOCUS_EVENT, focus);
  }, [blockId]);
  return (
    <NodeViewWrapper className={"board-block mind-block" + (props.selected ? " selected" : "")}
      data-block-id={blockId || undefined} data-board-block-ui="" data-mind-editor="" data-mode="mindmap" style={{ height }}
      onMouseDown={(event: React.MouseEvent<HTMLElement>) => {
        // WebKit can focus the outer editable document before a toolbar click, clearing its target.
        if (event.button !== 0 || !(event.target instanceof Element)) return;
        if (event.target.closest("button") && event.currentTarget.querySelector(".mm-tree:focus")) {
          event.preventDefault();
        }
      }}>
      <MindEditor root={history.root} readOnly={readOnly} height={height} onResize={setLiveHeight} host={{
        history, toast, openBoard, pins, references, presence, target: target?.id, targetRev: target?.rev,
        autoFocus: () => props.selected && editor.isFocused,
        exit: () => { if (!editor.isDestroyed) editor.view.focus(); },
        allowCopy: () => !editor.isDestroyed && mayTransferMap(editor.view.dom, "copy"),
        allowExport: () => !editor.isDestroyed && mayTransferMap(editor.view.dom, "export"),
        copyLink: docId && blockId ? (item) => {
          const location = blockAnchor(blockId, item.id);
          return browserLink(docId, location) ?? appLinkText(docId, label(item).slice(0, 80), location);
        } : undefined,
        comment: blockId && docId ? (item) => {
          const pos = props.getPos();
          if (typeof pos === "number") requestBoardComment({ blockId, pos, elementId: item.id, quote: label(item).slice(0, 120) });
        } : undefined,
      }} />
    </NodeViewWrapper>
  );
}
