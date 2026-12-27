import { ui } from "./i18n.js";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Tool } from "./Controls.js";
import { I } from "./icons.js";
import type { Scene } from "./layout.js";
import type { MapHistory } from "./MindEditor.js";
import { change, label, type Topic } from "./model.js";
import { same } from "./merge.js";
import { maxRelations, relationLabelLength, topicIndex, withRelations, type Relation } from "./relations.js";
import { Dialog, type Notice } from "./ui.js";

type Connection = { from: string; edge: Relation };
type Edit = { current: Connection; initial?: Connection };
type LinkOptions = {
  root: Topic; readOnly: boolean; apply: MapHistory["apply"]; focus: () => void; toast: Notice;
  reveal: (id: string) => void;
};

function key(link: Connection) { return JSON.stringify([link.from, link.edge.to]); }
function index(root: Topic) {
  const nodes = topicIndex(root);
  const byId = new Map<string, Connection[]>();
  let count = 0;
  for (const [from, item] of nodes) {
    for (const edge of item.pacRelations ?? []) {
      if (!nodes.has(edge.to)) continue;
      count++;
      for (const id of [from, edge.to]) {
        if (!byId.has(id)) byId.set(id, []);
        byId.get(id)!.push({ from, edge });
      }
    }
  }
  return { nodes, byId, count };
}

function saveConnection(root: Topic, before?: Connection, next?: Connection): Topic {
  const { nodes, count } = index(root);
  const find = (item: Connection) => nodes.get(item.from)?.pacRelations?.find((edge) => edge.to === item.edge.to);
  if (before && !same(before.edge, find(before))) throw new Error(ui("这条关联线已在别处修改，请重新打开"));
  if (next) {
    if (!nodes.has(next.from) || !nodes.has(next.edge.to)) throw new Error(ui("关联的主题已删除"));
    if ((!before || key(before) !== key(next)) && find(next)) throw new Error(ui("这两个主题之间已经有同方向的关联线"));
    if (!before && count >= maxRelations) throw new Error(ui("一张导图最多支持 {0} 条关联线", maxRelations));
  }
  let result = root;
  if (before && (!next || before.from !== next.from)) {
    result = change(result, before.from, (item) => withRelations(item, item.pacRelations!.filter((entry) => entry.to !== before.edge.to)));
  }
  if (next) result = change(result, next.from, (item) => {
    const edges = item.pacRelations ?? [];
    const other = edges.findIndex((entry) => entry.to === next.edge.to);
    return withRelations(item, other < 0 ? [...edges, next.edge] : edges.map((edge, i) => i === other ? next.edge : edge));
  });
  return result;
}

const colors = ["#2478db", "#138271", "#854cdb", "#d87013", "#d52d46", "#637189"];
const arrows = { end: "单向", both: "双向", none: "无箭头" };

function RelationDialog({ edit, title, apply, close }: {
  edit: Edit; title: (id: string) => string; apply: MapHistory["apply"]; close: () => void;
}) {
  const [form, setForm] = useState(edit.current);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const { from, edge } = form;
  const caption = edit.initial ? ui("编辑关联线") : ui("添加关联线");
  useEffect(() => { input.current?.focus(); }, []);
  function patch(patch: Partial<Relation>) {
    setForm({ from, edge: { ...edge, ...patch } });
    setError("");
  }
  function save(remove = false) {
    const next: Relation = { to: edge.to };
    if (edge.label?.trim()) next.label = edge.label.trim();
    if (edge.color) next.color = edge.color;
    if (edge.line === "solid") next.line = edge.line;
    if (edge.arrow && edge.arrow !== "end") next.arrow = edge.arrow;
    const update = remove ? undefined : { from, edge: next };
    try {
      if (same(edit.initial, update) || apply((root) => saveConnection(root, edit.initial, update))) close();
    } catch (err) {
      setError(err instanceof Error ? err.message : ui("无法修改关联线"));
    }
  }
  return <Dialog title={caption} className="mm-import mm-relation" close={close}>
    <div className="mm-dialog-head"><strong>{caption}</strong><Tool name={ui("关闭")} icon={<I.close />} onClick={close} /></div>
    <div className="mm-relation-ends">
      <span title={title(from)}>{title(from)}</span>
      <Tool name={ui("交换起点和终点")} icon={<I.swap />} onClick={() => {
        setForm({ from: edge.to, edge: { ...edge, to: from } });
        setError("");
      }} />
      <span title={title(edge.to)}>{title(edge.to)}</span>
    </div>
    <form onSubmit={(e) => { e.preventDefault(); save(); }}>
      <input aria-label={ui("关联说明")} ref={input} maxLength={relationLabelLength} placeholder={ui("填写关联说明（可选）")}
        value={edge.label ?? ""} onChange={(e) => patch({ label: e.target.value })} />
      <div className="mm-relation-styles">
        <div className="mm-switch">{Object.entries(arrows).map(([value, name]) => (
          <Tool key={value} name={ui(name)} text={ui(name)} active={(edge.arrow ?? "end") === value}
            onClick={() => patch({ arrow: value as Relation["arrow"] })} />
        ))}</div>
        <div className="mm-switch">{(["dashed", "solid"] as const).map((line) => (
          <Tool key={line} name={line === "dashed" ? ui("虚线") : ui("实线")} active={(edge.line ?? "dashed") === line}
            icon={<svg width="24" height="16"><path d="M3 8h18" strokeDasharray={line === "dashed" ? "4 3" : ""} strokeWidth="2" stroke="currentColor" /></svg>}
            onClick={() => patch({ line })} />
        ))}</div>
      </div>
      <div className="mm-swatches">
        <button type="button" aria-label={ui("默认连线颜色")} aria-pressed={!edge.color} onClick={() => patch({ color: undefined })}><I.close size={12} /></button>
        {colors.map((color, i) => <button key={color} type="button" aria-label={ui("连线颜色 {0}", (i + 1))}
          aria-pressed={color === edge.color} style={{ background: color }} onClick={() => patch({ color })} />)}
      </div>
      {error && <span role="alert">{error}</span>}
      <div className="mm-dialog-actions">
        {edit.initial && <button type="button" className="mm-delete" onClick={() => save(true)}>{ui("删除关联线")}</button>}
        <button type="button" onClick={close}>{ui("取消")}</button>
        <button type="submit" className="mm-primary">{ui("保存")}</button>
      </div>
    </form>
  </Dialog>;
}

export function useRelations({ root, readOnly, apply, focus, toast, reveal }: LinkOptions) {
  const [source, setSource] = useState<string>();
  const [list, setList] = useState<string>();
  const [edit, setEdit] = useState<Edit>();
  const { nodes, byId } = useMemo(() => index(root), [root]);
  const title = (id: string) => nodes.has(id) ? label(nodes.get(id)!) : ui("已删除主题");
  useEffect(() => {
    if (readOnly || (source && !nodes.has(source))) setSource(undefined);
    if (readOnly) setEdit(undefined);
  }, [readOnly, nodes, source]);

  function close() {
    setList(undefined);
    setSource(undefined);
    setEdit(undefined);
    focus();
  }
  function open(link: Connection) {
    if (readOnly) setList(link.from);
    else {
      setList(undefined);
      setEdit({ initial: link, current: link });
    }
  }
  function connect(from: string, to?: string) {
    if (readOnly) return;
    if (!to) { setSource(from); focus(); return; }
    if (from === to) return toast(ui("请选择另一个主题"), "info");
    if (!nodes.has(from) || !nodes.has(to)) { close(); return toast(ui("主题已被删除"), "info"); }
    setSource(undefined);
    const existing = nodes.get(from)?.pacRelations?.find((edge) => edge.to === to);
    if (existing) open({ from, edge: existing });
    else setEdit({ current: { from, edge: { to } } });
  }
  const entries = (list && byId.get(list)) || [];
  const dialog = edit && !readOnly ? <RelationDialog edit={edit} title={title} apply={apply} close={close} /> :
    list ? <Dialog className="mm-import mm-relations" title={ui("关联主题")} close={close}>
      <div className="mm-dialog-head"><strong>{ui("关联主题 · {0}", entries.length)}</strong>
        <Tool name={ui("关闭")} icon={<I.close />} onClick={close} /></div>
      {!entries.length && <p>{ui("这些关联线已被删除。")}</p>}
      {entries.map((link) => {
        const { from, edge } = link;
        const target = list === from ? edge.to : from;
        const name = title(target);
        const arrow = edge.arrow === "both" ? "↔" : edge.arrow === "none" ? "—" : list === from ? "→" : "←";
        return <div key={key(link)} className="mm-relation-row">
          <button type="button" aria-label={ui("定位到 {0}", name)} onClick={() => { close(); reveal(target); }}>
            <span style={{ color: edge.color ?? "var(--primary)" }}>{arrow}</span>
            <span>{name}{edge.label && <small>{edge.label}</small>}</span>
          </button>
          {!readOnly && <Tool name={ui("编辑与 {0} 的关联线", name)} icon={<I.edit />} onClick={() => open(link)} />}
        </div>;
      })}
    </Dialog> : null;
  return { source, close, connect, open, dialog, title, list: setList, count: (id: string) => byId.get(id)?.length ?? 0 };
}

// Keep a larger pointer target on the interactive canvas only. The visible
// path and label are drawn by the shared SVG renderer, including on export.
export function LinkHits({ scene, links }: { scene: Scene; links: ReturnType<typeof useRelations> }) {
  if (!scene.relations.length || links.source) return null;
  return <svg className="mm-link-hits" width="1" height="1">
    {scene.relations.map((link) => {
      const { edge, from, x, y, width, d } = link;
      const name = ui("关联线 {0} → {1}", links.title(from), links.title(edge.to));
      return <g key={key(link)} role="button" aria-label={name} tabIndex={-1}
        onPointerDown={(e) => { e.preventDefault(); e.stopPropagation(); }}
        onClick={(e) => { e.stopPropagation(); links.open(link); }}>
        <title>{edge.label || name}</title>
        <path d={d} fill="none" stroke="transparent" strokeWidth="14" />
        <rect x={x - Math.max(24, width) / 2} y={y - 13} width={Math.max(24, width)} height="26" fill="transparent" />
      </g>;
    })}
  </svg>;
}
