import { ui, documentError } from "./i18n.js";
// 文档所有权、密级、权限设置、权限申请、存储空间（飞书「查看云文档创建者、所有者和协作者」「转移云文档所有权」
// 「批量转移云文档所有权」「为云文档设置密级」「设置云文档分享、复制、下载、评论等权限」「申请云文档权限」
// 「设置云文档访问和点赞者头像可见范围」「查看并管理云文档存储空间」「释放我的存储空间」）。
// 服务端在 src/server/settings.js，导出 / 副本 / 评论在服务端也会校验。

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { url, type DocMeta, type Visitor } from "./api.js";
import { I } from "./icons.js";
import { Menu, Modal, confirmDialog, fullTime, relTime, toast, type MenuEntry } from "./ui.js";
import { WhoAvatar, WhoName, whoName } from "./agents.js";
import { DocPrefsModal, pref } from "./prefs.js";
import "./settings.css";

export type PermKey = "copy" | "export" | "comment";
export type Level = "public" | "internal" | "confidential" | "secret";

export const LEVELS: { id: Level; name: string; desc: string }[] = [
  { id: "public", name: ui("公开"), desc: ui("可以对外公开的内容") },
  { id: "internal", name: ui("内部"), desc: ui("仅限内部成员查看") },
  { id: "confidential", name: ui("机密"), desc: ui("显示水印，只有所有者能复制和导出") },
  { id: "secret", name: ui("绝密"), desc: ui("显示水印，只有所有者能复制和导出") },
];
export const levelName = (l?: string | null) => LEVELS.find((x) => x.id === l)?.name ?? "";
export const PERM_NAMES: Record<PermKey, string> = { copy: ui("复制内容"), export: ui("创建副本、打印、导出和下载"), comment: ui("评论") };
const STRICT = new Set(["confidential", "secret"]);

export interface PermState {
  value: "all" | "owner";
  from: string | null;
  inherited: boolean;
  byLevel?: boolean;
}
export interface DocSettingsView {
  docId: string;
  owner: Visitor | null;
  creator: Visitor | null;
  isOwner: boolean;
  classification: Level | null;
  perms: Record<PermKey, PermState>;
  ownPerms: Partial<Record<PermKey, "all" | "owner">>;
  can: Record<PermKey, boolean>;
  hideAvatars: boolean;
  visitCount: number;
  likeCount: number;
  allow?: Partial<Record<PermKey, (Visitor & { at?: string })[]>>;
  collaborators: (Visitor & { at: string | null; roles: string[] })[];
}
export interface StorageAsset {
  name: string;
  url: string;
  size: number;
  at: string;
  docs: { id: string; title: string; trashed: boolean; missing: boolean }[];
  historyDocs: { id: string; title: string }[];
  historyOnly: boolean;
  unused: boolean;
}
export interface StorageInfo {
  total: number;
  docs: number;
  history: number;
  assets: number;
  other: number;
  docCount: number;
  assetCount: number;
  unused: { count: number; size: number };
  historyOnly: { count: number; size: number };
  recent: number;
  graceMinutes: number;
  largest: StorageAsset[];
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url(path), init);
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.message ? documentError(body.message) : ui("请求失败（{0}）", res.status));
  }
  return (await res.json()) as T;
}
const json = (body: unknown, method = "POST") => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

export const settingsApi = {
  get: (id: string) => req<DocSettingsView>(`api/docs/${id}/settings`),
  put: (id: string, body: { classification?: Level | null; perms?: Partial<Record<PermKey, "all" | "owner" | null>>; hideAvatars?: boolean; revoke?: { perm: PermKey; id: string }[] }) =>
    req<DocSettingsView>(`api/docs/${id}/settings`, json(body, "PUT")),
  transfer: (ids: string[], owner: Visitor) =>
    req<{ transferred: string[]; skipped: { id: string; title?: string; reason: string }[] }>("api/owner/transfer", json({ ids, owner })),
  people: () => req<{ people: Visitor[] }>("api/people").then((r) => r.people),
  request: (id: string, perm: PermKey, text?: string) => req<{ sent?: boolean; already?: boolean }>(`api/docs/${id}/request`, json({ perm, text })),
  settle: (noticeId: string, approve: boolean) => req<{ status?: string }>(`api/requests/${noticeId}`, json({ approve })),
  storage: () => req<StorageInfo>("api/storage"),
  cleanup: () => req<{ removed: number; freed: number }>("api/storage/cleanup", json({})),
};

// 文档打开方式（飞书「设置云文档的默认打开方式」）：从文档库、主页、收藏、搜索打开文档时，
// 在当前页面切换，还是在新标签页打开。按本机保存。
const OPEN_KEY = "docs-open-mode";
export function openMode(): "same" | "new" {
  try {
    return localStorage.getItem(OPEN_KEY) === "new" ? "new" : "same";
  } catch {
    return "same";
  }
}
export function setOpenMode(mode: "same" | "new") {
  try {
    localStorage.setItem(OPEN_KEY, mode);
  } catch {}
  toast(mode === "new" ? ui("文档将在新标签页打开") : ui("文档将在当前页面打开"));
}

export function ownerOf(doc: Pick<DocMeta, "owner" | "createdBy">): Visitor | null {
  if (doc.owner?.id) return doc.owner;
  return doc.createdBy?.id && doc.createdBy.kind === "user" ? doc.createdBy : null;
}

// 当前访客对这篇文档的权限设置。文档（或上级文档）的所有者、密级、权限变了就重新取。
export function useDocSettings(doc: DocMeta, docs: DocMeta[]) {
  const [view, setView] = useState<DocSettingsView | null>(null);
  const key = useMemo(() => {
    const byId = new Map(docs.map((d) => [d.id, d]));
    const chain: unknown[] = [];
    let cur: DocMeta | undefined = doc;
    for (let i = 0; cur && i < 50; i++) {
      chain.push([cur.id, cur.owner?.id, cur.classification, cur.perms, cur.allow, cur.hideAvatars]);
      cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    }
    return JSON.stringify(chain);
  }, [doc, docs]);
  const refresh = useCallback(() => {
    settingsApi.get(doc.id).then(setView, () => {});
  }, [doc.id]);
  useEffect(() => {
    let live = true;
    settingsApi.get(doc.id).then((v) => live && setView(v), () => {});
    return () => {
      live = false;
    };
  }, [doc.id, key]);
  // 申请被同意后通知会刷新，这里跟着轮询一下（不频繁）
  useEffect(() => {
    const t = setInterval(() => document.visibilityState === "visible" && refresh(), 60_000);
    return () => clearInterval(t);
  }, [refresh]);
  return { settings: view?.docId === doc.id ? view : null, refresh, setSettings: setView };
}

// ---------- 密级标签 / 水印 ----------

export function ClassTag({ level, small }: { level?: string | null; small?: boolean }) {
  if (!level || !levelName(level)) return null;
  return (
    <span className={`class-tag lv-${level} ${small ? "small" : ""}`} title={ui("密级：{0}", levelName(level))}>
      {levelName(level)}
    </span>
  );
}

export function Watermark({ visitor }: { visitor: Visitor }) {
  const bg = useMemo(() => {
    const day = new Date();
    const name = whoName(visitor);
    const text = `${name}${visitor.id && visitor.id.toLowerCase() !== name.toLowerCase() ? ` ${visitor.id.slice(0, 16)}` : ""} ${day.getFullYear()}-${day.getMonth() + 1}-${day.getDate()}`;
    const esc = text.replace(/[<&>"]/g, (c) => `&#${c.charCodeAt(0)};`);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="280" height="180"><text x="20" y="110" transform="rotate(-22 140 90)" font-family="sans-serif" font-size="15" fill="rgba(100,106,115,0.13)">${esc}</text></svg>`;
    return `url("data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}")`;
  }, [visitor]);
  return <div className="doc-watermark" aria-hidden style={{ backgroundImage: bg }} />;
}

// ---------- 申请权限 ----------

function RequestModal({ docId, perm, owner, onClose }: { docId: string; perm: PermKey; owner: Visitor | null; onClose: () => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const send = async () => {
    setBusy(true);
    try {
      const r = await settingsApi.request(docId, perm, text.trim());
      toast(r.already ? ui("你已经有这项权限了，刷新后即可使用") : ui("申请已发送，所有者同意后会通知你"));
      onClose();
    } catch (e) {
      toast((e as Error).message || ui("申请失败"), "error");
      setBusy(false);
    }
  };
  return (
    <Modal
      title={ui("申请权限")}
      onClose={onClose}
      width={440}
      footer={
        <>
          <button className="btn" onClick={onClose}>{ui("取消")}</button>
          <button className="btn primary" disabled={busy || !owner} onClick={send}>{ui("发送申请")}</button>
        </>
      }
    >
      <div className="perm-request">
        <p>
          {ui("文档所有者已限制以下权限，申请并获批后即可使用。")} <b>{PERM_NAMES[perm]}</b>
        </p>
        {owner ? (
          <div className="perm-owner">
            <WhoAvatar who={owner} size={24} /> <WhoName who={owner} /> <span className="muted">{ui("文档所有者")}</span>
          </div>
        ) : (
          <p className="muted">{ui("这篇文档没有所有者，无法申请。")}</p>
        )}
        <textarea placeholder={ui("申请理由（选填）")} maxLength={200} value={text} onChange={(e) => setText(e.target.value)} />
      </div>
    </Modal>
  );
}

export function requestAccess(docId: string, perm: PermKey, owner: Visitor | null) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const close = () => {
    root.unmount();
    host.remove();
  };
  root.render(<RequestModal docId={docId} perm={perm} owner={owner} onClose={close} />);
}

/** 没有权限时的提示：说明原因，并提供「向所有者申请」。 */
export function deny(docId: string, perm: PermKey, settings: DocSettingsView | null) {
  const why = settings?.perms[perm]?.byLevel ? ui("该文档密级为「{0}」。", levelName(settings.classification)) : "";
  toast([why, ui("所有者已限制「{0}」。", PERM_NAMES[perm])].filter(Boolean).join(" "), "info", settings?.owner ? { label: ui("向所有者申请"), run: () => requestAccess(docId, perm, settings.owner) } : undefined);
}

/** 菜单项受权限限制时：保留菜单项，提示「无权限」，点了说明原因并可申请。 */
export function gate(entry: MenuEntry, perm: PermKey, docId: string, settings: DocSettingsView | null): MenuEntry {
  if (!settings || settings.can[perm] || typeof entry !== "object" || !("label" in entry)) return entry;
  const { submenu: _s, ...rest } = entry;
  return { ...rest, hint: ui("无权限"), onClick: () => deny(docId, perm, settings) };
}

// ---------- 选择人 ----------

function PeoplePicker({ value, onChange, exclude }: { value: Visitor | null; onChange: (v: Visitor) => void; exclude?: string }) {
  const [people, setPeople] = useState<Visitor[] | null>(null);
  const [q, setQ] = useState("");
  useEffect(() => {
    settingsApi.people().then(setPeople, () => setPeople([]));
  }, []);
  const list = (people ?? []).filter((p) => p.id !== exclude && (!q || `${p.label} ${p.id}`.toLowerCase().includes(q.toLowerCase())));
  return (
    <div className="people-picker">
      <label className="people-search">
        <I.search size={14} />
        <input autoFocus placeholder={ui("搜索用户")} value={q} onChange={(e) => setQ(e.target.value)} />
      </label>
      <div className="people-list">
        {people === null && <div className="muted small-pad">{ui("加载中…")}</div>}
        {people !== null && !list.length && <div className="muted small-pad">{ui("没有可选的用户：在这里打开过、编辑或评论过文档的人会出现在列表中")}</div>}
        {list.map((p) => (
          <button key={p.id} className={`people-row ${value?.id === p.id ? "on" : ""}`} onClick={() => onChange(p)}>
            <WhoAvatar who={p} size={24} />
            <span className="people-name">{p.label}</span>
            <span className="muted people-id">{p.id}</span>
            {value?.id === p.id && <I.check size={14} />}
          </button>
        ))}
      </div>
    </div>
  );
}

// ---------- 转移所有者（单篇） ----------

export function TransferOwnerModal({ doc, owner, onClose, onDone }: { doc: DocMeta; owner: Visitor | null; onClose: () => void; onDone?: () => void }) {
  const [target, setTarget] = useState<Visitor | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!target) return;
    const ok = await confirmDialog({ title: ui("转移所有权？"), body: ui("转移后「{0}」成为「{1}」的所有者，你将不能再修改它的权限设置和密级。", target.label, doc.title || ui("未命名文档")), ok: ui("转移") });
    if (!ok) return;
    setBusy(true);
    try {
      await settingsApi.transfer([doc.id], target);
      toast(ui("已将所有权转移给 {0}", target.label));
      onDone?.();
      onClose();
    } catch (e) {
      toast((e as Error).message || ui("转移失败"), "error");
      setBusy(false);
    }
  };
  return (
    <Modal
      title={ui("转移所有者")}
      onClose={onClose}
      width={460}
      footer={
        <>
          <button className="btn" onClick={onClose}>{ui("取消")}</button>
          <button className="btn primary" disabled={!target || busy} onClick={submit}>{ui("转移")}</button>
        </>
      }
    >
      <p className="muted transfer-note">
        {ui("当前所有者：")} {owner ? <WhoName who={owner} /> : ui("无")} · {ui("转移后新所有者可以管理权限、密级并继续转移。你保留查看和编辑权限。")}
      </p>
      <PeoplePicker value={target} onChange={setTarget} exclude={owner?.id} />
    </Modal>
  );
}

// ---------- 批量转移所有权 ----------

export function BatchTransferModal({ docs, visitor, onClose }: { docs: DocMeta[]; visitor: Visitor; onClose: () => void }) {
  const mine = useMemo(
    () => docs.filter((d) => !d.trashedAt && (ownerOf(d)?.id ?? visitor.id) === visitor.id).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    [docs, visitor.id],
  );
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [step, setStep] = useState<"docs" | "person">("docs");
  const [target, setTarget] = useState<Visitor | null>(null);
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState("");
  const shown = mine.filter((d) => !q || d.title.toLowerCase().includes(q.toLowerCase()));
  const toggle = (id: string) =>
    setSel((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const allOn = shown.length > 0 && shown.every((d) => sel.has(d.id));
  const submit = async () => {
    if (!target || !sel.size) return;
    setBusy(true);
    try {
      const r = await settingsApi.transfer([...sel], target);
      toast(r.skipped.length ? ui("已转移 {0} 篇，{1} 篇未转移", r.transferred.length, r.skipped.length) : ui("已将 {0} 篇文档转移给 {1}", r.transferred.length, target.label));
      onClose();
    } catch (e) {
      toast((e as Error).message || ui("转移失败"), "error");
      setBusy(false);
    }
  };
  return (
    <Modal
      title={ui("批量转移所有权")}
      onClose={onClose}
      width={560}
      footer={
        step === "docs" ? (
          <>
            <span className="muted foot-count">{ui("已选 {0} 篇", sel.size)}</span>
            <button className="btn" onClick={onClose}>{ui("取消")}</button>
            <button className="btn primary" disabled={!sel.size} onClick={() => setStep("person")}>{ui("下一步")}</button>
          </>
        ) : (
          <>
            <button className="btn" onClick={() => setStep("docs")}>{ui("上一步")}</button>
            <button className="btn primary" disabled={!target || busy} onClick={submit}>{ui("转移 {0} 篇文档", sel.size)}</button>
          </>
        )
      }
    >
      {step === "docs" ? (
        <div className="batch-docs">
          <div className="batch-head">
            <label className="people-search">
              <I.search size={14} />
              <input placeholder={ui("搜索我是所有者的文档")} value={q} onChange={(e) => setQ(e.target.value)} />
            </label>
            <label className="batch-all">
              <input
                type="checkbox"
                checked={allOn}
                onChange={() =>
                  setSel((s) => {
                    const n = new Set(s);
                    for (const d of shown) allOn ? n.delete(d.id) : n.add(d.id);
                    return n;
                  })
                }
              />
              {ui("全选")}
            </label>
          </div>
          <div className="batch-list">
            {!shown.length && <div className="muted small-pad">{ui("没有你是所有者的文档")}</div>}
            {shown.map((d) => (
              <label key={d.id} className="batch-row">
                <input type="checkbox" checked={sel.has(d.id)} onChange={() => toggle(d.id)} />
                {d.icon ? <span className="doc-emoji">{d.icon}</span> : <I.docBlue size={16} />}
                <span className="batch-title">{d.title || ui("未命名文档")}</span>
                <ClassTag level={d.classification} small />
                <span className="muted batch-time">{relTime(d.updatedAt)}</span>
              </label>
            ))}
          </div>
        </div>
      ) : (
        <>
          <p className="muted transfer-note">{ui("选择新的所有者。转移后你不能再修改这些文档的权限设置和密级。")}</p>
          <PeoplePicker value={target} onChange={setTarget} exclude={visitor.id} />
        </>
      )}
    </Modal>
  );
}

// ---------- 权限设置 ----------

function PermRow({
  label,
  desc,
  state,
  own,
  hasParent,
  onChange,
}: {
  label: string;
  desc: string;
  state: PermState;
  own: "all" | "owner" | undefined;
  hasParent: boolean;
  onChange: (v: "all" | "owner" | null) => void;
}) {
  const value = own ?? (hasParent ? "inherit" : "all");
  return (
    <div className="perm-row">
      <div className="perm-text">
        <div className="perm-label">{label}</div>
        <div className="muted perm-desc">
          {desc}
          {state.byLevel && <span className="perm-warn">{ui("（密级要求：仅所有者）")}</span>}
        </div>
      </div>
      <select value={value} onChange={(e) => onChange(e.target.value === "inherit" ? null : (e.target.value as "all" | "owner"))}>
        {hasParent && <option value="inherit">{!own && !state.byLevel ? ui("{0}（{1}）", ui("继承上级文档"), state.value === "owner" ? ui("仅所有者") : ui("所有可以查看的人")) : ui("继承上级文档")}</option>}
        <option value="all">{ui("所有可以查看的人")}</option>
        <option value="owner">{ui("仅所有者")}</option>
      </select>
    </div>
  );
}

export function PermissionsModal({ doc, settings, onChange, onClose }: { doc: DocMeta; settings: DocSettingsView; onChange: (v: DocSettingsView) => void; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const save = async (body: Parameters<typeof settingsApi.put>[1]) => {
    setBusy(true);
    try {
      onChange(await settingsApi.put(doc.id, body));
    } catch (e) {
      toast((e as Error).message || ui("保存失败"), "error");
    } finally {
      setBusy(false);
    }
  };
  const hasParent = !!doc.parentId;
  const granted = Object.entries(settings.allow ?? {}).flatMap(([perm, list]) => (list ?? []).map((p) => ({ perm: perm as PermKey, p })));
  return (
    <Modal title={ui("权限设置")} onClose={onClose} width={560}>
      <div className={`perm-settings ${busy ? "busy" : ""}`}>
        <div className="perm-section">{ui("谁可以复制、导出和评论")}</div>
        <PermRow label={ui("谁可以复制内容")} desc={ui("复制正文文字、复制为公众号格式")} state={settings.perms.copy} own={settings.ownPerms.copy} hasParent={hasParent} onChange={(v) => save({ perms: { copy: v } })} />
        <PermRow label={ui("谁可以创建副本、打印、导出和下载")} desc={ui("创建副本、版本、模板，打印，下载为 Word / Markdown / PDF")} state={settings.perms.export} own={settings.ownPerms.export} hasParent={hasParent} onChange={(v) => save({ perms: { export: v } })} />
        <PermRow label={ui("谁可以评论")} desc={ui("添加评论和回复")} state={settings.perms.comment} own={settings.ownPerms.comment} hasParent={hasParent} onChange={(v) => save({ perms: { comment: v } })} />
        {(doc.children ?? 0) > 0 && <p className="muted perm-note">{ui("子文档没有单独设置的项会继承这里的设置。")}</p>}
        <div className="perm-section">{ui("访问记录和点赞者头像")}</div>
        <div className="perm-row">
          <div className="perm-text">
            <div className="perm-label">{ui("谁可以看到点赞者和访问者的头像")}</div>
            <div className="muted perm-desc">{ui("关闭后其他人只能看到人数")}</div>
          </div>
          <select value={settings.hideAvatars ? "owner" : "all"} onChange={(e) => save({ hideAvatars: e.target.value === "owner" })}>
            <option value="all">{ui("所有可以查看的人")}</option>
            <option value="owner">{ui("仅所有者")}</option>
          </select>
        </div>
        {granted.length > 0 && (
          <>
            <div className="perm-section">{ui("已同意的申请")}</div>
            {granted.map(({ perm, p }) => (
              <div key={`${perm}-${p.id}`} className="perm-grant">
                <WhoAvatar who={p} size={22} />
                <span className="people-name">{p.label}</span>
                <span className="muted">{ui("可以{0}", PERM_NAMES[perm])}</span>
                <button className="link-btn" onClick={() => save({ revoke: [{ perm, id: p.id }] })}>{ui("收回")}</button>
              </div>
            ))}
          </>
        )}
        <p className="muted perm-note">{ui("只有所有者可以修改这些设置。导出、创建副本和评论在服务端同样会校验。")}</p>
      </div>
    </Modal>
  );
}

/** ⋯ 菜单里的「设置密级」子菜单 */
export function levelMenu(doc: DocMeta, onChange: (v: DocSettingsView) => void): MenuEntry[] {
  const set = (level: Level | null) =>
    settingsApi.put(doc.id, { classification: level }).then(
      (v) => {
        onChange(v);
        toast(level ? ui("已设置密级：{0}", levelName(level)) : ui("已取消密级"));
      },
      (e) => toast(e.message || ui("设置失败"), "error"),
    );
  return [
    { label: ui("未设置"), checked: !doc.classification, onClick: () => void set(null) },
    "-",
    ...LEVELS.map((l) => ({ label: l.name, hint: STRICT.has(l.id) ? ui("水印") : undefined, checked: doc.classification === l.id, onClick: () => void set(l.id) })),
  ];
}

// ---------- 文档信息：所有者、协作者、访问次数 ----------

export function DocInfoPeople({ doc }: { doc: DocMeta }) {
  const [view, setView] = useState<DocSettingsView | null>(null);
  const [transfer, setTransfer] = useState(false);
  const load = useCallback(() => {
    settingsApi.get(doc.id).then(setView, () => {});
  }, [doc.id]);
  useEffect(load, [load]);
  if (!view) return null;
  return (
    <>
      <div className="info-row">
        <span>{ui("所有者")}</span>
        <span className="info-user">
          {view.owner ? (
            <>
              <WhoAvatar who={view.owner} size={20} /> <WhoName who={view.owner} />
            </>
          ) : (
            "—"
          )}
          {view.isOwner && (
            <button className="link-btn" onClick={() => setTransfer(true)}>
              {ui("转移")}
            </button>
          )}
        </span>
      </div>
      {view.classification && (
        <div className="info-row">
          <span>{ui("密级")}</span>
          <ClassTag level={view.classification} />
        </div>
      )}
      <div className="info-row">
        <span>{ui("访问次数")}</span>
        {/* 飞书：关掉「访问记录」后也看不到自己文档的访问记录 */}
        <span>{pref("visits") ? view.visitCount : <span className="muted">{ui("已关闭访问记录")}</span>}</span>
      </div>
      <div className="info-row info-collab">
        <span>{ui("协作者")}</span>
        <span className="collab-list">
          {view.collaborators.length === 0 && "—"}
          {view.collaborators.slice(0, 12).map((c) => (
            <span key={`${c.kind}:${c.id}`} className="collab-chip" title={`${whoName(c)} · ${c.roles.includes("edit") ? ui("编辑过") : ui("评论过")}${c.at ? ` · ${fullTime(c.at)}` : ""}`}>
              <WhoAvatar who={c} size={20} />
              <span>{whoName(c)}</span>
            </span>
          ))}
          {view.collaborators.length > 12 && <span className="muted">{ui("等 {0} 位", view.collaborators.length)}</span>}
        </span>
      </div>
      {transfer && <TransferOwnerModal doc={doc} owner={view.owner} onClose={() => setTransfer(false)} onDone={load} />}
    </>
  );
}

// ---------- 存储空间 ----------

export function formatSize(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

const IMG = /\.(png|jpe?g|gif|webp|svg)$/;

export function StorageModal({ onClose, onOpen }: { onClose: () => void; onOpen?: (id: string) => void }) {
  const [info, setInfo] = useState<StorageInfo | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    settingsApi.storage().then(setInfo, (e) => setError(e.message || ui("读取失败")));
  }, []);
  useEffect(load, [load]);
  const clean = async () => {
    if (!info) return;
    const ok = await confirmDialog({
      title: ui("清理未被引用的附件？"),
      body: ui("将删除 {0} 个没有被任何文档（含回收站）、历史版本或模板引用的附件，释放 {1}。删除后无法恢复。", info.unused.count, formatSize(info.unused.size)),
      ok: ui("清理"),
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      const r = await settingsApi.cleanup();
      toast(r.removed ? ui("已清理 {0} 个附件，释放 {1}", r.removed, formatSize(r.freed)) : ui("没有可清理的附件"));
      load();
    } catch (e) {
      toast((e as Error).message || ui("清理失败"), "error");
    } finally {
      setBusy(false);
    }
  };
  const parts = info
    ? [
        { key: "docs", name: ui("文档正文"), size: info.docs, cls: "s-docs" },
        { key: "history", name: ui("历史版本"), size: info.history, cls: "s-history" },
        { key: "assets", name: ui("图片和附件"), size: info.assets, cls: "s-assets" },
        { key: "other", name: ui("其他"), size: info.other, cls: "s-other" },
      ]
    : [];
  return (
    <Modal title={ui("存储空间")} onClose={onClose} width={680}>
      {!info && !error && <div className="muted small-pad">{ui("正在统计…")}</div>}
      {error && <div className="muted small-pad">{error}</div>}
      {info && (
        <div className="storage">
          <div className="storage-total">
            <b>{formatSize(info.total)}</b>
            <span className="muted">{ui("已使用 · {0} 篇文档 · {1} 个附件", info.docCount, info.assetCount)}</span>
          </div>
          <div className="storage-bar">
            {parts.map((p) => (
              <span key={p.key} className={p.cls} style={{ width: `${info.total ? (p.size / info.total) * 100 : 0}%` }} title={`${p.name} ${formatSize(p.size)}`} />
            ))}
          </div>
          <div className="storage-legend">
            {parts.map((p) => (
              <span key={p.key}>
                <i className={p.cls} /> {p.name} <b>{formatSize(p.size)}</b>
              </span>
            ))}
          </div>
          <div className="storage-clean">
            <div>
              <div className="perm-label">{ui("释放存储空间")}</div>
              <div className="muted perm-desc">
                {info.unused.count ? ui("{0} 个附件没有被任何文档引用，共 {1}", info.unused.count, formatSize(info.unused.size)) : ui("没有未被引用的附件")}
                {" · "}{ui("仅被历史版本引用的附件会保留，以便恢复历史版本。")}{info.historyOnly.count ? ui("（{0} 个，{1}）", info.historyOnly.count, formatSize(info.historyOnly.size)) : ""} {ui("回收站中的文档也算引用，彻底删除后才能清理。最近 {0} 分钟内上传的附件不会被清理。", info.graceMinutes)}
              </div>
            </div>
            <button className="btn primary" disabled={!info.unused.count || busy} onClick={clean}>
              {ui("清理未被引用的附件")}
            </button>
          </div>
          <div className="perm-section">{ui("占用最大的附件")}</div>
          <div className="storage-list">
            {!info.largest.length && <div className="muted small-pad">{ui("还没有上传过图片或附件")}</div>}
            {info.largest.map((a) => (
              <div key={a.name} className="storage-row">
                <span className="storage-thumb">{IMG.test(a.name) ? <img src={url(a.url)} alt="" loading="lazy" /> : <I.attach size={16} />}</span>
                <span className="storage-main">
                  <a className="storage-name" href={url(a.url)} target="_blank" rel="noreferrer">
                    {a.name}
                  </a>
                  <span className="storage-refs">
                    {a.unused ? (
                      <span className="storage-badge unused">{ui("未被引用")}</span>
                    ) : a.historyOnly ? (
                      <span className="storage-badge history">{ui("仅历史版本引用")}</span>
                    ) : (
                      a.docs.map((d) => (
                        <button key={d.id} className="link-btn" disabled={d.missing || !onOpen} onClick={() => {
                          onOpen?.(d.id);
                          onClose();
                        }}>
                          {d.title || ui("未命名文档")}
                          {d.trashed ? ui("（回收站）") : ""}
                        </button>
                      ))
                    )}
                  </span>
                </span>
                <span className="storage-size">{formatSize(a.size)}</span>
                <span className="muted storage-at">{relTime(a.at)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </Modal>
  );
}

// ---------- 文档库标题与右键菜单 ----------

export function LibraryHeading({ docs, visitor, onOpen }: { docs: DocMeta[]; visitor: Visitor; onOpen: () => void }) {
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const [modal, setModal] = useState<"transfer" | "prefs" | null>(null);
  return (
    <>
      <button className="section-toggle" onClick={onOpen} onContextMenu={(e) => {
        e.preventDefault();
        setMenu(e.currentTarget);
      }}>
        {ui("我的文档库")}
      </button>
      {menu && (
        <Menu
          anchor={menu}
          placement="bottom-start"
          onClose={() => setMenu(null)}
          items={[
            { label: ui("文档偏好设置"), icon: <I.doc />, onClick: () => setModal("prefs") },
            {
              label: ui("文档打开方式"),
              icon: <I.doc />,
              hint: openMode() === "new" ? ui("新标签页") : ui("当前页面"),
              submenu: [
                { label: ui("在当前页面打开"), checked: openMode() === "same", onClick: () => setOpenMode("same") },
                { label: ui("在新标签页打开"), checked: openMode() === "new", onClick: () => setOpenMode("new") },
              ],
            },
            { label: ui("批量转移所有权"), icon: <I.user />, disabled: visitor.kind !== "user", onClick: () => setModal("transfer") },
          ]}
        />
      )}
      {modal === "prefs" && <DocPrefsModal onClose={() => setModal(null)} />}
      {modal === "transfer" && <BatchTransferModal docs={docs} visitor={visitor} onClose={() => setModal(null)} />}
    </>
  );
}
