import { ui } from "./i18n.js";
import React, { useLayoutEffect, useMemo, useState } from "react";
import type { Result } from "./draft.js";
import { Tool } from "./Controls.js";
import { I } from "./icons.js";
import { branchData, writeClipboard } from "./io.js";
import type { Box, Scene } from "./layout.js";
import { label, type Note, type Placement, type Topic } from "./model.js";
import { formatSelection, groupSelection, moveSelection, removeSelection, selection, type Selection } from "./selection.js";
import { Dialog, type Notice } from "./ui.js";

type Picked = { branch: string; anchor: string; ids: Set<string>; persistent: boolean };
type Options = {
  branch: Topic; active: string | null; scene: Scene; readOnly: boolean;
  activate: (id: string | null) => void; focus: () => void; toast: Notice;
  apply: (transform: (root: Topic) => Topic) => boolean;
  added: (result: Result) => void; reveal: (id: string) => void;
};

export function useMultiSelect({ branch, active, scene, readOnly, activate, focus, toast, apply, added, reveal }: Options) {
  const [state, setState] = useState<Picked>();
  const [deletion, confirm] = useState<Selection>();
  const current = useMemo(() => {
    if (!state || state.branch !== branch.id) return;
    const visible = new Set([...state.ids].filter((id) => scene.byId.has(id)));
    if (visible.size) return selection(branch, visible);
  }, [state, scene, branch]);

  // A fold, filter or remote deletion can hide only part of the selection.
  // Never silently apply the next formatting action to a hidden row.
  useLayoutEffect(() => {
    if (!state) return;
    if (!current) { setState(undefined); return; }
    const first = current.items[0].id;
    if (!active || !current.ids.has(active)) activate(first);
    if (current.ids.size !== state.ids.size) setState({
      ...state, ids: new Set(current.ids), anchor: current.ids.has(state.anchor) ? state.anchor : first,
    });
  }, [state, current, active, activate]);
  useLayoutEffect(() => { if (readOnly) confirm(undefined); }, [readOnly]);

  function clear() {
    setState(undefined);
  }
  function choose(box: Box, range = false, persistent = false) {
    const id = box.item.id;
    const anchor = (state && scene.byId.get(state.anchor)) || (active && scene.byId.get(active)) || box;
    const ids = new Set(current?.ids ?? (active && scene.byId.has(active) ? [active] : []));
    if (persistent) {
      ids.clear();
      ids.add(id);
    } else if (range) {
      ids.clear();
      for (let i = Math.min(anchor.index, box.index); i <= Math.max(anchor.index, box.index); i++) ids.add(scene.boxes[i].item.id);
    } else if (ids.has(id)) ids.delete(id);
    else ids.add(id);
    const next = ids.has(id) ? id : [...ids].at(-1) ?? null;
    setState(next ? { branch: branch.id, ids, anchor: range ? anchor.item.id : next, persistent: persistent || !!state?.persistent } : undefined);
    activate(next);
    focus();
  }
  function all() {
    const anchor = active ?? branch.id;
    setState({ branch: branch.id, anchor, ids: new Set(scene.boxes.map((box) => box.item.id)), persistent: !!state?.persistent });
    activate(anchor);
    focus();
  }
  function selectArea(hits: string[], append: boolean) {
    if (!hits.length) return;
    const ids = new Set(append ? current?.ids ?? (active && scene.byId.has(active) ? [active] : []) : []);
    for (const id of hits) ids.add(id);
    const anchor = hits[0];
    setState(ids.size > 1 || state?.persistent ? {
      branch: branch.id, anchor, ids, persistent: !!state?.persistent,
    } : undefined);
    activate(anchor);
    focus();
  }
  function update(patch: Note) {
    return !!current && !readOnly && apply((root) => formatSelection(root, current, patch));
  }
  function group() {
    if (!current?.groupable || readOnly) return;
    let result: Result | undefined;
    if (apply((root) => {
      result = groupSelection(root, current);
      return result?.root ?? root;
    }) && result) {
      clear();
      added(result);
    }
  }
  function move(target: string, where: Placement) {
    if (!current?.movable || readOnly) return;
    if (apply((root) => moveSelection(root, current, target, where))) reveal(current.roots[0].item.id);
    focus();
  }
  function requestDelete() {
    if (current?.movable && !readOnly) confirm(current);
  }
  function erase(snapshot: Selection) {
    confirm(undefined);
    if (!snapshot.movable || readOnly) return;
    if (apply((root) => removeSelection(root, snapshot))) {
      clear();
      activate(snapshot.roots[0].parent!.id);
    } else toast(ui("所选分支已发生变化，未删除任何内容"), "info");
    focus();
  }
  function data(list: boolean) {
    if (current) return branchData(current.roots.map((entry) => entry.item), list);
  }
  async function copy(list: boolean) {
    const contents = data(list);
    if (contents && await writeClipboard(contents)) toast(ui("已复制 {0} 个分支", current!.roots.length), "ok");
    else toast(ui("无法访问剪贴板"), "error");
    focus();
  }
  const dialog = !readOnly && deletion && (
    <Dialog className="mm-import mm-remove" title={ui("删除所选分支")} close={() => confirm(undefined)}>
      <div className="mm-dialog-head"><strong>{ui("删除 {0} 个分支？", deletion.roots.length)}</strong>
        <Tool name={ui("关闭确认")} icon={<I.close />} onClick={() => confirm(undefined)} />
      </div>
      <p>{ui("连同子主题共 {0} 个主题，包括折叠和隐藏的内容。可以一次撤销。", deletion.covered.size)}</p>
      <div className="mm-preview">{deletion.roots.slice(0, 5).map(({ item }) => <div key={item.id}>{label(item)}</div>)}
        {deletion.roots.length > 5 && <small>{ui("另有 {0} 个分支", deletion.roots.length - 5)}</small>}</div>
      <div className="mm-dialog-actions">
        <button type="button" onClick={() => confirm(undefined)}>{ui("取消")}</button>
        <button type="button" className="mm-delete" onClick={() => erase(deletion)}>{ui("确认删除")}</button>
      </div>
    </Dialog>
  );
  return {
    current, persistent: !!state?.persistent, clear, choose, all, selectArea, update, group, move, requestDelete, erase, copy, data, dialog,
    exit: () => { clear(); focus(); },
  };
}

export function MultiTools({ multi, readOnly, format, copy, connect }: {
  connect: (from: string, to: string) => void;
  multi: ReturnType<typeof useMultiSelect>; readOnly: boolean; format: (target: HTMLElement) => void; copy: () => void;
}) {
  const { current } = multi;
  if (!current) return null;
  return <>
    <Tool name={ui("退出多选")} icon={<I.close />} onClick={multi.exit} />
    <span className="mm-selection-count" role="status">{ui("已选 {0} 项", current.ids.size)}</span>
    <Tool name={ui("全选可见主题")} icon={<I.selectAll />} onClick={multi.all} />
    {!readOnly && <>
      <Tool name={ui("批量设置文字样式和图标")} icon={<I.textColor />} onClick={format} />
      <Tool name={current.common.done ? ui("批量取消完成") : ui("批量标记完成")} icon={<I.task />} active={!!current.common.done}
        onClick={() => multi.update({ done: !current.common.done })} />
      {current.items.length === 2 && <Tool name={ui("关联所选主题")} icon={<I.relation />}
        onClick={() => connect(current.items[0].id, current.items[1].id)} />}
      {current.groupable && <Tool name={ui("插入共同父主题")} icon={<I.branch />} text={ui("共同父主题")} onClick={multi.group} />}
    </>}
    <Tool name={ui("复制所选分支")} icon={<I.copy />} onClick={copy} />
    {!readOnly && <Tool name={ui("删除所选分支")} icon={<I.trash />} disabled={!current.movable} onClick={multi.requestDelete} />}
  </>;
}
