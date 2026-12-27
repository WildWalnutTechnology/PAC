import { ui } from "./i18n.js";
// 画板增强（对标飞书画板）：模板库、便签 / 分区、批量排版、查找替换、翻译（交给 PAC Agent）、
// 以及把 Mermaid 代码块升级为画板。Plait 相关模块全部按需加载，避免进入首屏包。
import React, { useEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import type { PlaitBoard, PlaitElement } from "@plait/core";
import { createRoot } from "react-dom/client";
import { createPacAppBridge } from "@t3tools/pac-app-sdk/browser";
import { Modal, toast, confirmDialog, relTime } from "./ui.js";
import { api, type BoardTemplateMeta } from "./api.js";
import { elementText, requestBoardComment } from "./boardComments.js";
import type { BoardTemplateId } from "./boardTemplates.js";
import "./boardTools.css";

const loadTemplates = () => import("./boardTemplates.js");
const loadCore = () => import("@plait/core");

// ---------- 模板库 ----------

const svg = (children: React.ReactNode) => (
  <svg viewBox="0 0 120 72" width="120" height="72" aria-hidden="true">{children}</svg>
);
const R = (x: number, y: number, w: number, h: number, fill: string, stroke = "none", rx = 3) => (
  <rect x={x} y={y} width={w} height={h} rx={rx} fill={fill} stroke={stroke} strokeWidth="1.2" />
);

export const BOARD_TEMPLATES: { id: BoardTemplateId; name: string; desc: string; thumb: React.ReactNode }[] = [
  { id: "blank", name: ui("空白画板"), desc: ui("从零开始自由绘制"), thumb: svg(<text x="60" y="42" textAnchor="middle" fontSize="26" fill="#8F959E">+</text>) },
  {
    id: "flow", name: ui("流程图"), desc: ui("开始、判断、分支与结束"),
    thumb: svg(<>{R(44, 4, 32, 12, "#fff", "#3370FF", 6)}{R(44, 26, 32, 12, "#fff", "#3370FF")}<path d="M60 44l12 8-12 8-12-8z" fill="#fff" stroke="#3370FF" />{R(8, 46, 26, 12, "#fff", "#3370FF")}{R(86, 46, 26, 12, "#fff", "#3370FF")}<path d="M60 16v10M60 38v6M48 52H34M72 52h14" stroke="#646A73" /></>),
  },
  {
    id: "swimlane", name: ui("泳道图"), desc: ui("跨角色 / 部门的协作流程"),
    thumb: svg(<>{R(4, 4, 112, 64, "#fff", "#646A73", 0)}<path d="M4 25h112M4 46h112M16 4v64M28 4v64" stroke="#646A73" strokeWidth=".8" />{R(36, 9, 22, 11, "#E1EAFF", "#3370FF")}{R(66, 30, 22, 11, "#E1EAFF", "#3370FF")}{R(90, 51, 22, 11, "#E1EAFF", "#3370FF")}</>),
  },
  {
    id: "org", name: ui("组织架构图"), desc: ui("团队层级与汇报关系"),
    thumb: svg(<>{R(46, 4, 28, 12, "#3370FF")}{R(10, 30, 28, 12, "#E1EAFF", "#3370FF")}{R(46, 30, 28, 12, "#E1EAFF", "#3370FF")}{R(82, 30, 28, 12, "#E1EAFF", "#3370FF")}{R(10, 56, 28, 12, "#fff", "#3370FF")}{R(82, 56, 28, 12, "#fff", "#3370FF")}<path d="M60 16v14M24 23h72M24 23v7M96 23v7M24 42v14M96 42v14" stroke="#646A73" fill="none" /></>),
  },
  {
    id: "swot", name: ui("SWOT 分析"), desc: ui("优势、劣势、机会、威胁"),
    thumb: svg(<>{R(8, 4, 50, 30, "#E1EAFF")}{R(62, 4, 50, 30, "#FEEAD2")}{R(8, 38, 50, 30, "#D9F5D6")}{R(62, 38, 50, 30, "#FDE2E2")}<text x="33" y="24" textAnchor="middle" fontSize="12" fill="#245BDB">S</text><text x="87" y="24" textAnchor="middle" fontSize="12" fill="#C25700">W</text><text x="33" y="58" textAnchor="middle" fontSize="12" fill="#237804">O</text><text x="87" y="58" textAnchor="middle" fontSize="12" fill="#C41D1D">T</text></>),
  },
  {
    id: "kanban", name: ui("看板（便签）"), desc: ui("待办 / 进行中 / 已完成"),
    thumb: svg(<>{[0, 1, 2].map((i) => <g key={i}>{R(6 + i * 38, 4, 34, 64, "#F5F6F7", "#BBBFC4")}{R(10 + i * 38, 14, 26, 14, ["#FFF1B8", "#D6E4FF", "#D9F7BE"][i])}{i < 2 && R(10 + i * 38, 32, 26, 14, ["#FFF1B8", "#D6E4FF"][i])}</g>)}</>),
  },
  {
    id: "brainstorm", name: ui("头脑风暴（便签）"), desc: ui("围绕核心问题发散想法"),
    thumb: svg(<>{R(4, 4, 112, 64, "#FAFAFA", "#BBBFC4")}<ellipse cx="60" cy="36" rx="16" ry="10" fill="#fff" stroke="#3370FF" />{([[12, 12, "#FFF1B8"], [46, 10, "#D9F7BE"], [86, 12, "#D6E4FF"], [12, 48, "#FFD6E7"], [50, 50, "#EFDBFF"], [86, 48, "#FFE7BA"]] as const).map(([x, y, f], i) => <React.Fragment key={i}>{R(x, y, 22, 14, f)}</React.Fragment>)}</>),
  },
];

/** 选中的模板：内置模板按 id 生成，社区模板从服务端取画板数据。 */
export type PickedTemplate = { key: string; blank?: boolean; elements: () => Promise<any[]> };

const builtin = (id: BoardTemplateId): PickedTemplate => ({
  key: id,
  blank: id === "blank",
  elements: async () => (id === "blank" ? [] : (await loadTemplates()).buildTemplate(id)),
});
const community = (id: string): PickedTemplate => ({
  key: `community:${id}`,
  elements: async () => clone((await api.getBoardTemplate(id)).data.children ?? []),
});
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

/** 社区模板缩略图：服务端存的是归一化的元素外接矩形。 */
function PreviewThumb({ preview }: { preview: BoardTemplateMeta["preview"] }) {
  if (!preview?.length) return svg(<text x="60" y="42" textAnchor="middle" fontSize="12" fill="#8F959E">{ui("画板")}</text>);
  const W = Math.max(...preview.map((b) => b.x + b.w), 0.01);
  const H = Math.max(...preview.map((b) => b.y + b.h), 0.01);
  const s = Math.min(108 / W, 60 / H);
  const ox = (120 - W * s) / 2;
  const oy = (72 - H * s) / 2;
  return svg(
    <>
      {preview.map((b, i) =>
        b.line ? (
          <line key={i} x1={ox + b.x * s} y1={oy + b.y * s} x2={ox + (b.x + b.w) * s} y2={oy + (b.y + b.h) * s} stroke="#646A73" strokeWidth="1" />
        ) : (
          <rect key={i} x={ox + b.x * s} y={oy + b.y * s} width={Math.max(1, b.w * s)} height={Math.max(1, b.h * s)} rx="2"
            fill={b.fill && b.fill !== "none" && b.fill !== "transparent" ? b.fill : "#fff"} stroke="#3370FF" strokeWidth="1" />
        ),
      )}
    </>,
  );
}

function CommunityTemplates({ busy, pick }: { busy: string | null; pick: (t: PickedTemplate) => void }) {
  const [list, setList] = useState<BoardTemplateMeta[] | null>(null);
  const [me, setMe] = useState<string | null>(null);
  useEffect(() => {
    api.listBoardTemplates().then(setList, (e) => {
      toast(ui("加载社区模板失败：{0}", e instanceof Error ? e.message : e), "error");
      setList([]);
    });
    api.me().then((r) => setMe(r.visitor?.id ?? null), () => {});
  }, []);
  const remove = async (t: BoardTemplateMeta) => {
    if (!(await confirmDialog({ title: ui("删除这个社区模板？"), body: ui("「{0}」删除后，其他人也无法再使用。", t.name), ok: ui("删除"), danger: true }))) return;
    try {
      await api.deleteBoardTemplate(t.id);
      setList((l) => (l ?? []).filter((x) => x.id !== t.id));
      toast(ui("已删除模板"));
    } catch (e) {
      toast(ui("删除失败：{0}", e instanceof Error ? e.message : e), "error");
    }
  };
  if (list === null) return <div className="bt-community-empty">{ui("加载中…")}</div>;
  if (!list.length) {
    return <div className="bt-community-empty" data-testid="board-community-empty">{ui("模板社区还没有模板。在画板右侧工具栏点「发布」，把画板分享给大家。")}</div>;
  }
  return (
    <div className="bt-template-grid" data-testid="board-community-list">
      {list.map((t) => {
        const key = `community:${t.id}`;
        return (
          <div key={t.id} role="button" tabIndex={0} className={`bt-template ${busy === key ? "busy" : ""} ${busy ? "disabled" : ""}`}
            data-community-template={t.id} title={t.description || t.name}
            onClick={() => !busy && pick(community(t.id))}
            onKeyDown={(e) => e.key === "Enter" && !busy && pick(community(t.id))}>
            <span className="bt-template-thumb"><PreviewThumb preview={t.preview} /></span>
            <span className="bt-template-name">{t.name}</span>
            <span className="bt-template-desc">
              {busy === key ? ui("插入中…") : `${t.createdBy?.label ?? ui("匿名")} · ${relTime(t.createdAt)}`}
            </span>
            {t.description && <span className="bt-template-desc bt-template-note">{t.description}</span>}
            {me && t.createdBy?.id === me && (
              <button className="bt-template-del" title={ui("删除我发布的模板")} aria-label={ui("删除模板")}
                onClick={(e) => {
                  e.stopPropagation();
                  remove(t);
                }}>{ui("删除")}</button>
            )}
          </div>
        );
      })}
    </div>
  );
}

function TemplatePicker({ onPick, onClose, allowBlank }: { onPick: (t: PickedTemplate) => Promise<void>; onClose: () => void; allowBlank: boolean }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [tab, setTab] = useState<"builtin" | "community">("builtin");
  const pick = async (t: PickedTemplate) => {
    if (busy) return;
    setBusy(t.key);
    try {
      await onPick(t);
      onClose();
    } catch (e) {
      toast(ui("模板生成失败：{0}", e instanceof Error ? e.message : String(e)), "error");
      setBusy(null);
    }
  };
  return (
    <Modal title={ui("选择画板模板")} onClose={onClose} width={640} className="bt-template-modal">
      <div className="bt-template-tabs" role="tablist">
        <button role="tab" aria-selected={tab === "builtin"} className={tab === "builtin" ? "on" : ""} onClick={() => setTab("builtin")}>{ui("推荐模板")}</button>
        <button role="tab" aria-selected={tab === "community"} className={tab === "community" ? "on" : ""} onClick={() => setTab("community")} data-testid="board-community-tab">{ui("社区模板")}</button>
      </div>
      {tab === "builtin" ? (
        <div className="bt-template-grid" data-testid="board-template-picker">
          {BOARD_TEMPLATES.filter((t) => allowBlank || t.id !== "blank").map((t) => (
            <button key={t.id} className={`bt-template ${busy === t.id ? "busy" : ""}`} disabled={!!busy} onClick={() => pick(builtin(t.id))} data-template={t.id}>
              <span className="bt-template-thumb">{t.thumb}</span>
              <span className="bt-template-name">{t.name}</span>
              <span className="bt-template-desc">{busy === t.id ? ui("生成中…") : t.desc}</span>
            </button>
          ))}
        </div>
      ) : (
        <CommunityTemplates busy={busy} pick={pick} />
      )}
    </Modal>
  );
}

function mount(render: (close: () => void) => React.ReactNode) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const close = () => {
    root.unmount();
    host.remove();
  };
  root.render(render(close));
}

export function openBoardTemplatePicker(onPick: (t: PickedTemplate) => Promise<void>, allowBlank = true) {
  mount((close) => <TemplatePicker onPick={onPick} onClose={close} allowBlank={allowBlank} />);
}

/** 斜杠菜单「画板」：先选模板，再在原位置插入画板块。取消则什么也不插入。 */
export function insertBoardWithTemplate(editor: Editor, at: number) {
  openBoardTemplatePicker(async (t) => {
    const children = await t.elements();
    if (editor.isDestroyed) return;
    const pos = Math.min(at, editor.state.doc.content.size);
    editor.chain().focus().insertContentAt(pos, {
      type: "boardBlock",
      attrs: { mode: "whiteboard", height: t.blank ? 460 : 560, data: { children } },
    }).run();
  });
}

// ---------- 发布到模板社区 ----------

function PublishTemplate({ elements, partial, onClose }: { elements: any[]; partial: boolean; onClose: () => void }) {
  const [name, setName] = useState("");
  const [desc, setDesc] = useState("");
  const [busy, setBusy] = useState(false);
  const go = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    try {
      await api.publishBoardTemplate({ name: name.trim(), description: desc.trim() || undefined, data: { children: elements } });
      toast(ui("已发布到模板社区"));
      onClose();
    } catch (e) {
      toast(ui("发布失败：{0}", e instanceof Error ? e.message : e), "error");
      setBusy(false);
    }
  };
  return (
    <Modal title={ui("发布到模板社区")} onClose={onClose} width={440}
      footer={<><button className="btn" onClick={onClose}>{ui("取消")}</button><button className="btn primary" disabled={!name.trim() || busy} onClick={go} data-testid="board-publish-submit">{busy ? ui("发布中…") : ui("发布")}</button></>}>
      <div className="bt-publish" data-testid="board-publish">
        <div className="muted small">{partial ? ui("将选中的 {0} 个元素", elements.length) : ui("将整个画板")}{ui("发布为社区模板，所有人都能在「模板 → 社区模板」中使用。")}</div>
        <input autoFocus maxLength={60} placeholder={ui("模板名称")} value={name} data-testid="board-publish-name"
          onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && go()} />
        <textarea maxLength={200} rows={3} placeholder={ui("模板描述（选填）")} value={desc} onChange={(e) => setDesc(e.target.value)} />
      </div>
    </Modal>
  );
}

export function publishBoardTemplateDialog(elements: any[], partial: boolean) {
  mount((close) => <PublishTemplate elements={elements} partial={partial} onClose={close} />);
}

// ---------- 流程图 / UML 升级为画板 ----------

export async function convertMermaidBlockToBoard(editor: Editor, getPos: () => number | undefined, node: PMNode) {
  const code = node.textContent.trim();
  if (!code) return toast(ui("代码为空，无法转为画板"), "error");
  try {
    const children = await (await loadTemplates()).mermaidToElements(code);
    const pos = getPos();
    const cur = typeof pos === "number" && !editor.isDestroyed ? editor.state.doc.nodeAt(pos) : null;
    // 转换是异步的：期间代码被改动就不覆盖。
    if (!cur || cur.type.name !== "codeBlock" || cur.textContent.trim() !== code) {
      return toast(ui("代码块已变化，请重试"), "error");
    }
    editor.chain().focus().insertContentAt({ from: pos!, to: pos! + cur.nodeSize }, {
      type: "boardBlock",
      attrs: { mode: "whiteboard", height: 560, data: { children } },
    }).run();
    toast(ui("已转为画板"));
  } catch (e) {
    toast(ui("转为画板失败：{0}", e instanceof Error ? e.message.split("\n")[0] : String(e)), "error");
  }
}

// ---------- 画板里的文字：查找 / 替换 ----------

type Leaf = { text: string };
const isLeaf = (v: any): v is Leaf => v && typeof v === "object" && typeof v.text === "string";

/** 依次访问元素自身的文字叶子（图形 text、连线 texts、泳道 cells、导图 data.topic），不进入子节点。 */
function eachOwnLeaf(el: any, fn: (leaf: Leaf) => void) {
  const walk = (v: any) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!v || typeof v !== "object") return;
    if (isLeaf(v)) return fn(v);
    for (const k in v) walk(v[k]);
  };
  for (const k in el) if (k !== "children" && k !== "points" && k !== "id") walk(el[k]);
}

type Visit = { el: any; path: number[] };
function eachElement(list: any[], fn: (v: Visit) => void, base: number[] = []) {
  list.forEach((el, i) => {
    const path = [...base, i];
    fn({ el, path });
    if (Array.isArray(el?.children) && el.children.length && el.children.every((c: any) => c && typeof c.id === "string")) {
      eachElement(el.children, fn, path);
    }
  });
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
type Match = { path: number[]; leaf: number; index: number };

function findMatches(children: any[], q: string): Match[] {
  if (!q) return [];
  const re = new RegExp(escapeRe(q), "gi");
  const out: Match[] = [];
  eachElement(children, ({ el, path }) => {
    let leaf = 0;
    eachOwnLeaf(el, (l) => {
      for (const m of l.text.matchAll(re)) out.push({ path, leaf, index: m.index ?? 0 });
      leaf++;
    });
  });
  return out;
}

/** 生成替换后的自有属性（深拷贝，不动 children），只返回有变化的键。 */
function rewriteOwn(el: any, edit: (text: string, leaf: number) => string): Record<string, any> | null {
  const changed: Record<string, any> = {};
  let leaf = 0;
  for (const k in el) {
    if (k === "children" || k === "points" || k === "id") continue;
    const copy = JSON.parse(JSON.stringify(el[k] ?? null));
    let dirty = false;
    const walk = (v: any) => {
      if (Array.isArray(v)) return v.forEach(walk);
      if (!v || typeof v !== "object") return;
      if (isLeaf(v)) {
        const next = edit(v.text, leaf++);
        if (next !== v.text) {
          v.text = next;
          dirty = true;
        }
        return;
      }
      for (const key in v) walk(v[key]);
    };
    walk(copy);
    if (dirty) changed[k] = copy;
  }
  return Object.keys(changed).length ? changed : null;
}

const nodeAt = (children: any[], path: number[]) => path.slice(1).reduce((n, i) => n.children[i], children[path[0]]);

function FindReplace({ board, onClose }: { board: PlaitBoard; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [rep, setRep] = useState("");
  const [cur, setCur] = useState(0);
  const [tick, setTick] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  // 画板内容可能随时被编辑，每次渲染都重新数（文字量很小）。tick 只用来在替换后触发重渲染。
  void tick;
  const matches = findMatches(board.children as any[], q);
  const at = matches.length ? Math.min(cur, matches.length - 1) : -1;

  useEffect(() => inputRef.current?.focus(), []);
  useEffect(() => setCur(0), [q]);

  const reveal = async (m: Match | undefined) => {
    if (!m) return;
    const { getRectangleByElements, BoardTransforms, Transforms } = await loadCore();
    const top = (board.children as any[])[m.path[0]];
    if (!top) return;
    try {
      const rect = getRectangleByElements(board, [top], false);
      BoardTransforms.moveToCenter(board, [rect.x + rect.width / 2, rect.y + rect.height / 2]);
      Transforms.addSelectionWithTemporaryElements(board, [top]);
    } catch {
      /* 元素尚未渲染时忽略定位 */
    }
  };
  const step = (d: number) => {
    if (!matches.length) return;
    const next = (at + d + matches.length) % matches.length;
    setCur(next);
    reveal(matches[next]);
  };
  const replaceIn = async (only: Match | null) => {
    if (!q || !matches.length) return;
    const { Transforms } = await loadCore();
    const re = new RegExp(escapeRe(q), "gi");
    const paths = only ? [only.path] : [...new Map(matches.map((m) => [m.path.join("."), m.path])).values()];
    let n = 0;
    for (const path of paths) {
      const el = nodeAt(board.children as any[], path);
      if (!el) continue;
      const props = rewriteOwn(el, (text, leaf) => {
        if (!only) return text.replace(re, () => (n++, rep));
        if (leaf !== only.leaf) return text;
        return text.replace(re, (m, idx: number) => (idx === only.index ? (n++, rep) : m));
      });
      if (props) Transforms.setNode(board, props as Partial<PlaitElement>, path);
    }
    setTick((t) => t + 1);
    if (!only) toast(n ? ui("已替换 {0} 处", n) : ui("没有可替换的内容"));
  };

  return (
    <div className="bt-find" data-testid="board-find" onMouseDown={(e) => e.stopPropagation()}>
      <div className="bt-find-row">
        <input ref={inputRef} placeholder={ui("在画板中查找")} value={q} onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") step(e.shiftKey ? -1 : 1);
            if (e.key === "Escape") onClose();
          }} />
        <span className="bt-find-count" data-testid="board-find-count">{q ? (matches.length ? `${at + 1}/${matches.length}` : ui("0 个结果")) : ""}</span>
        <button title={ui("上一个")} disabled={!matches.length} onClick={() => step(-1)}>↑</button>
        <button title={ui("下一个")} disabled={!matches.length} onClick={() => step(1)}>↓</button>
        <button title={ui("关闭")} onClick={onClose}>✕</button>
      </div>
      <div className="bt-find-row">
        <input placeholder={ui("替换为")} value={rep} onChange={(e) => setRep(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && replaceIn(matches[at] ?? null)} />
        <button className="bt-text-btn" disabled={!matches.length} onClick={() => replaceIn(matches[at] ?? null)}>{ui("替换")}</button>
        <button className="bt-text-btn" disabled={!matches.length} onClick={() => replaceIn(null)}>{ui("全部替换")}</button>
      </div>
    </div>
  );
}

// ---------- 浮层工具条 ----------

const ALIGN_ACTIONS = [
  ["alignLeft", ui("左对齐"), 2],
  ["alignHorizontalCenter", ui("水平居中"), 2],
  ["alignRight", ui("右对齐"), 2],
  ["alignTop", ui("顶端对齐"), 2],
  ["alignVerticalCenter", ui("垂直居中"), 2],
  ["alignBottom", ui("底端对齐"), 2],
  ["distributeHorizontal", ui("水平等距分布"), 3],
  ["distributeVertical", ui("垂直等距分布"), 3],
] as const;

const LANGS = [ui("英文"), ui("中文"), ui("日文"), ui("韩文"), ui("法文"), ui("德文"), ui("西班牙文")];
const STICKY_FILLS = ["#FFF1B8", "#D9F7BE", "#D6E4FF", "#FFD6E7", "#EFDBFF", "#FFE7BA"];

function viewportCenter(board: PlaitBoard, core: typeof import("@plait/core")): [number, number] {
  const rect = core.PlaitBoard.getBoardContainer(board).getBoundingClientRect();
  const origin = core.getViewportOrigination(board) ?? [0, 0];
  const zoom = board.viewport.zoom || 1;
  return [origin[0] + rect.width / 2 / zoom, origin[1] + rect.height / 2 / zoom];
}

function fitAll(board: PlaitBoard, core: typeof import("@plait/core")) {
  const { width, height } = core.PlaitBoard.getBoardContainer(board).getBoundingClientRect();
  const b = core.getRectangleByElements(board, board.children, true);
  if (!b.width || !b.height || width < 60 || height < 120) return;
  const zoom = Math.max(0.2, Math.min(1, (width - 80) / b.width, (height - 150) / b.height));
  core.BoardTransforms.updateViewport(board, [b.x + b.width / 2 - width / (2 * zoom), b.y + b.height / 2 - (height / 2 + 10) / zoom], zoom);
}

type Panel = "sticky" | "align" | "translate" | "find" | null;

export function BoardTools({ board, readOnly, editor, node, selected, getPos }: {
  board: PlaitBoard | null; readOnly: boolean; editor: Editor; node: PMNode;
  /** 画板里当前选中的元素 */
  selected: PlaitElement[];
  getPos: () => number | undefined;
}) {
  const [panel, setPanel] = useState<Panel>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const stickyCount = useRef(0);

  useEffect(() => {
    if (!panel || panel === "find") return;
    const down = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setPanel(null);
    };
    document.addEventListener("mousedown", down);
    return () => document.removeEventListener("mousedown", down);
  }, [panel]);

  if (!board) return null;

  // 评论选中的图形：只读画板也能评论（飞书「在画板中评论与协作」）
  const comment = () => {
    if (!selected.length) return toast(ui("请先在画板中选中要评论的图形"));
    const blockId = node.attrs["block-id"] ?? "";
    if (!blockId) return toast(ui("画板还没保存，请稍后再试"), "error");
    const pos = getPos();
    const quote = selected.map(elementText).filter(Boolean).join(" / ").slice(0, 120) || ui("图形");
    requestBoardComment({ pos: typeof pos === "number" ? pos : 0, blockId, elementId: String(selected[0].id), quote });
  };
  const commentBtn = selected.length > 0 && (
    <button onClick={comment} title={ui("评论选中的图形")} data-testid="board-comment-btn">{ui("评论")}</button>
  );

  if (readOnly) {
    if (!commentBtn) return null;
    return (
      <div className="bt-root plait-board-attached" data-testid="board-tools"
        onMouseDown={(e) => {
          e.stopPropagation();
          e.preventDefault();
        }}
        onPointerUp={(e) => e.stopPropagation()}>
        <div className="bt-bar">{commentBtn}</div>
      </div>
    );
  }

  const toggle = (p: Panel) => setPanel((cur) => (cur === p ? null : p));

  const publish = () => {
    const partial = selected.length > 0;
    const elements = clone(partial ? selected : board.children);
    if (!elements.length) return toast(ui("画板还是空的，先画点什么再发布"));
    publishBoardTemplateDialog(elements, partial);
  };

  const insertTemplate = () =>
    openBoardTemplatePicker(async (t) => {
      const core = await loadCore();
      const elements = await t.elements();
      if (!elements.length) return;
      const wasEmpty = board.children.length === 0;
      const [cx, cy] = viewportCenter(board, core);
      const rects = elements.filter((e: any) => Array.isArray(e.points) && e.points.length).map((e: any) => core.RectangleClient.getRectangleByPoints(e.points));
      const r = rects.length ? core.RectangleClient.getBoundingRectangle(rects) : { width: 0, height: 0 };
      board.insertFragment({ elements }, [cx - r.width / 2, cy - r.height / 2], core.WritableClipboardOperationType.paste);
      if (wasEmpty) setTimeout(() => fitAll(board, core), 60);
      toast(ui("已插入模板"));
    }, false);

  const addSticky = async (fill: string) => {
    setPanel(null);
    const [core, tpl] = await Promise.all([loadCore(), loadTemplates()]);
    const [cx, cy] = viewportCenter(board, core);
    // 连续添加时错开一点，避免完全叠在一起。
    const offset = (stickyCount.current++ % 6) * 28;
    const el = tpl.sticky(cx - 90 + offset, cy - 60 + offset, ui("便签"), fill);
    core.Transforms.insertNode(board, el, [board.children.length]);
    core.Transforms.addSelectionWithTemporaryElements(board, [el]);
  };

  const addSection = async () => {
    const [core, tpl] = await Promise.all([loadCore(), loadTemplates()]);
    const [cx, cy] = viewportCenter(board, core);
    const els = tpl.section(cx - 240, cy - 160, 480, 320, ui("分区"));
    // 分区垫在最底层，不遮挡已有内容。
    els.forEach((el, i) => core.Transforms.insertNode(board, el, [i]));
    core.Transforms.addSelectionWithTemporaryElements(board, els.slice(1));
  };

  const align = async (fn: (typeof ALIGN_ACTIONS)[number][0], min: number) => {
    const [core, common] = await Promise.all([loadCore(), import("@plait/common")]);
    const n = core.getSelectedElements(board).length;
    if (n < min) return toast(ui("请先在画板中选中至少 {0} 个元素（按住 Shift 点选或框选）", min));
    common.AlignTransform[fn](board);
  };

  const translate = (lang: string) => {
    setPanel(null);
    if (window.parent === window) return toast(ui("在 PAC 中打开文档后可用"));
    const docId = editor.view.dom.getAttribute("data-editor") ?? "";
    const blockId = node.attrs["block-id"] ?? "";
    if (!docId || !blockId) return toast(ui("画板还没保存，请稍后再试"), "error");
    const prompt =
      ui("请把文档（id {0}）中画板块 {1} 里的全部文字翻译成{2}。先用 {3} 读出该块，它的 Markdown 形如 {4}。", docId, blockId, lang, "doc.read", ":::board\\n<base64>\\n:::") + "\n" +
      ui("Base64 解码后是 UTF-8 JSON {0}。把 {1} 里所有形如 {2} 的文字叶子（图形 {3}、连线 {4}、泳道 / 表格 {5}、思维导图 {6}）翻译成{7}。", "{mode, height, data}", "data.children", '{"text": "..."}', "text", "texts", "cells", "data.topic", lang) + "\n" +
      ui("专有名词和代码保持原样，不要改动 id、坐标、样式等其它字段。再按同样格式重新编码，用 {0} 写回这个块，带上 {1}。完成后简要告诉我翻译了多少处。", "block.update", "expectedRevision");
    const host = createPacAppBridge({ appId: "pac.docs" });
    try {
      host.askAgent({ target: docId, prompt });
      toast(ui("已交给 Agent 翻译画板"));
    } finally {
      host.dispose();
    }
  };

  return (
    <div ref={rootRef} className="bt-root plait-board-attached" data-testid="board-tools"
      onMouseDown={(e) => {
        // 不让浮层点击清空画板选区、也不触发文档选中整块。
        e.stopPropagation();
        if (!(e.target as HTMLElement).closest("input")) e.preventDefault();
      }}
      onPointerUp={(e) => e.stopPropagation()}>
      <div className="bt-bar">
        {commentBtn}
        <button onClick={insertTemplate} title={ui("插入模板")}>{ui("模板")}</button>
        <button className={panel === "sticky" ? "on" : ""} onClick={() => toggle("sticky")} title={ui("添加便签")}>{ui("便签")}</button>
        <button onClick={addSection} title={ui("添加分区")}>{ui("分区")}</button>
        <button className={panel === "align" ? "on" : ""} onClick={() => toggle("align")} title={ui("批量排版")}>{ui("排版")}</button>
        <button className={panel === "find" ? "on" : ""} onClick={() => toggle("find")} title={ui("查找替换")}>{ui("查找")}</button>
        <button className={panel === "translate" ? "on" : ""} onClick={() => toggle("translate")} title={ui("翻译画板内容")}>{ui("翻译")}</button>
        <button onClick={publish} title={selected.length ? ui("把选中的元素发布到模板社区") : ui("把画板发布到模板社区")} data-testid="board-publish-btn">{ui("发布")}</button>
      </div>
      {panel === "sticky" && (
        <div className="bt-pop" data-testid="board-sticky-colors">
          <div className="bt-pop-title">{ui("便签颜色")}</div>
          <div className="bt-colors">
            {STICKY_FILLS.map((c) => <button key={c} className="bt-color" style={{ background: c }} onClick={() => addSticky(c)} aria-label={ui("便签 {0}", c)} />)}
          </div>
        </div>
      )}
      {panel === "align" && (
        <div className="bt-pop bt-align" data-testid="board-align">
          <div className="bt-pop-title">{ui("批量排版（先选中多个元素）")}</div>
          {ALIGN_ACTIONS.map(([fn, name, min]) => <button key={fn} onClick={() => align(fn, min)}>{name}</button>)}
        </div>
      )}
      {panel === "translate" && (
        <div className="bt-pop" data-testid="board-translate">
          <div className="bt-pop-title">{ui("翻译画板内容为")}</div>
          {LANGS.map((l) => <button key={l} onClick={() => translate(l)}>{l}</button>)}
        </div>
      )}
      {panel === "find" && <FindReplace board={board} onClose={() => setPanel(null)} />}
    </div>
  );
}
