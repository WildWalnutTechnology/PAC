import { ui } from "./i18n";
import React, { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { MindEditor, type MapHistory, type MindHost } from "@t3tools/pac-mindmap";
import { getRoot, label, withinBudget, type Topic } from "@t3tools/pac-mindmap/model";
import { same } from "@t3tools/pac-mindmap/merge";
import type { MindChannel } from "./mindPresence";
import { useBoardComments } from "./BoardComments";
import { I } from "@t3tools/pac-mindmap/icons";
import { pruneRelations } from "@t3tools/pac-mindmap/relations";

export function MindPicker({ maps, open }: { maps: Topic[]; open: (id: string) => void }) {
  if (!maps.length) return null;
  if (maps.length === 1) return (
    <button className="board-map-picker" type="button" onClick={() => open(maps[0].id)}
      title={ui("在思维笔记中编辑导图和大纲")}><I.mindmap />{ui("思维笔记")}</button>
  );
  return <label className="board-map-picker">
    <I.mindmap />{ui("思维笔记")}
    <select value="" aria-label={ui("选择思维导图")} onChange={(e) => { if (e.target.value) open(e.target.value); }}>
      <option value="" disabled>{ui("选择思维导图")}</option>
      {maps.map((map, index) => <option value={map.id} key={map.id}>{index + 1}. {label(map).slice(0, 70)}</option>)}
    </select>
  </label>;
}

type Message = { text: string; action?: Parameters<MindHost["toast"]>[2] };
type State = { current: Topic; past: Topic[]; future: Topic[] };

export function BoardMindEditor({ phone, root, channel, close, save, boardId, target, targetRev, commentsRev, flush, onSelected, recovered, acknowledge }: {
  phone: boolean;
  channel: MindChannel;
  recovered: MapHistory["recovered"];
  acknowledge: () => void;
  onSelected: MindHost["onSelected"];
  commentsRev: number;
  flush: () => Promise<boolean>;
  root: Topic;
  boardId: string;
  close: () => void;
  save: (value: Topic) => boolean;
  target?: string;
  targetRev?: number;
}) {
  const peers = useSyncExternalStore(channel.subscribe, channel.read);
  const { pins, comment, dialog } = useBoardComments(boardId, root, commentsRev, flush);
  const stack = useRef<State>({ current: root, past: [], future: [] });
  const commit = useRef(save);
  const commands = useRef(Promise.resolve());
  const [message, setMessage] = useState<Message>();
  const timer = useRef<number>(undefined);
  const toast: MindHost["toast"] = (text, _kind, action) => {
    clearTimeout(timer.current);
    setMessage({ text, action });
    timer.current = window.setTimeout(() => setMessage(undefined), action ? 6500 : 3000);
  };
  // A rename or an edit to another element also sends a fresh board object.
  // Only invalidate undo snapshots if this map actually changed.
  const unchanged = same(root, stack.current.current);
  useLayoutEffect(() => { commit.current = save; }, [save]);
  useLayoutEffect(() => {
    if (!same(root, stack.current.current)) stack.current = { current: root, past: [], future: [] };
    else stack.current.current = root;
  }, [root]);
  useLayoutEffect(() => () => { window.clearTimeout(timer.current); commit.current = () => false; }, []);

  const history: MapHistory = {
    recovered, acknowledge,
    apply(update) {
      const state = stack.current;
      const changed = update(state.current);
      if (changed === state.current) return false;
      const next = pruneRelations(changed);
      if (!getRoot({ children: [next] }) || !withinBudget(next)) {
        toast(ui("导图过大，请减少层级或图片后重试"), "info");
        return false;
      }
      if (!commit.current(next)) {
        toast(ui("画板内容过大，未写入本次修改"), "error");
        return false;
      }
      state.past.push(state.current);
      if (state.past.length > 100) state.past.shift();
      state.future.length = 0;
      // An intervening edit invalidates history commands still waiting for a save.
      stack.current = { ...state, current: next };
      return true;
    },
    undo(redo = false) {
      const state = stack.current;
      // A reload can keep an in-flight request alive, but cannot send another
      // snapshot queued behind it. Serialize history commands before showing
      // the result, and drop a command if an edit replaced its history.
      commands.current = commands.current.then(async () => {
        if (state !== stack.current || !await flush() || state !== stack.current) return;
        const source = redo ? state.future : state.past;
        const target = redo ? state.past : state.future;
        const item = source.at(-1);
        if (!item || !commit.current(item)) return;
        source.pop();
        target.push(state.current);
        state.current = item;
      });
    },
    canUndo: unchanged && !!stack.current.past.length,
    canRedo: unchanged && !!stack.current.future.length,
  };
  return (
    <div className="board-mind-note" data-board-block-ui="" data-mind-editor="">
      <MindEditor root={root} readOnly={false} host={{
        phone, history, toast, pins, comment, presence: { peers, report: channel.report }, onSelected, exit: close, closeBoard: close, target, targetRev,
        copyLink: (item) => {
          const ref = boardId + "#mind-" + root.id + "." + item.id;
          return "[" + ui("思维笔记") + "](pac-app:pac.board?target=" + encodeURIComponent(ref) + ")";
        },
      }}>{dialog}</MindEditor>
      {message && <div className="board-note-toast" role="status">{message.text}
        {message.action && <button type="button" onClick={message.action.run}>{message.action.label}</button>}
      </div>}
    </div>
  );
}
