import { memberName, ui, documentError, listSeparator } from "./i18n.js";
// 分享与协作者（飞书「云文档和文件夹协作者介绍」「添加用户组为协作者」「分享云文档」「链接分享」「分享文件夹」
// 「对外分享」「加密分享」「停止分享」）。服务端在 src/server/sharing.js，读写和 websocket 都按角色校验。

import React, { useEffect, useMemo, useState } from "react";
import { url, api, type DocMeta, type Visitor } from "./api.js";
import { I } from "./icons.js";
import { Menu, Modal, Popover, confirmDialog, toast, Avatar, colorFor, type MenuEntry } from "./ui.js";
import { browserLink, publicAddress, type PublicAddress } from "./documentLinks.js";
import { copyText, downloadUrl, printDoc, safeFilename } from "./io.js";
import { appLinkText } from "../shared/links.js";
import { toQR } from "toqr";
import "./sharing.css";

export type Role = "view" | "edit" | "manage";
export type LinkScope = "closed" | "org" | "anyone";
export const ROLE_NAMES: Record<Role, string> = { view: ui("可阅读"), edit: ui("可编辑"), manage: ui("可管理") };
export const LINK_NAMES: Record<LinkScope, string> = {
  closed: ui("关闭链接分享"),
  org: ui("组织内获得链接的人"),
  anyone: ui("互联网上获得链接的人"),
};
const LINK_DESC: Record<LinkScope, string> = {
  closed: ui("只有协作者可以访问"),
  org: ui("能打开这台云电脑「文档」应用的人"),
  anyone: ui("组织外的人不用登录，只能阅读，看得到评论"),
};

export interface Member {
  kind: "user" | "group";
  id: string;
  label: string;
  role: Role;
  inherited?: boolean;
  from?: string;
  fromTitle?: string;
  groupSize?: number;
}
export interface ShareView {
  docId: string;
  role: Role | null;
  owner: Visitor | null;
  members: Member[];
  link: { link: LinkScope; role: "view" | "edit"; inherited: boolean; from: string | null; fromTitle?: string; default: boolean; hasPassword: boolean; password?: string | null };
  needsPassword: boolean;
}
export interface Group {
  id: string;
  name: string;
  owner?: Visitor;
  members: { id: string; label: string }[];
}
export interface Sensitive {
  kind: "phone" | "idcard" | "bankcard";
  label: string;
  count: number;
  samples: string[];
}
function sensitiveName(item: Sensitive) {
  if (item.kind === "phone") return ui("手机号");
  if (item.kind === "bankcard") return ui("银行卡号");
  if (item.kind === "idcard") return ui("身份证号");
  return item.label;
}
const usable = (a: PublicAddress | null) => !!a?.url && a.state === "ready";
interface Candidates {
  people: Visitor[];
  groups: { kind: "group"; id: string; label: string; size: number; mine: boolean }[];
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url(path), init);
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw Object.assign(new Error(body.message ? documentError(body.message) : ui("请求失败（{0}）", res.status)), { status: res.status, data: body.data });
  }
  return (await res.json()) as T;
}
const json = (body: unknown, method = "POST") => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

export const shareApi = {
  get: (id: string) => req<ShareView>(`api/docs/${id}/share`),
  candidates: () => req<Candidates>("api/share/candidates"),
  members: (id: string, body: { add?: Partial<Member>[]; update?: Partial<Member>[]; remove?: Partial<Member>[] }) =>
    req<ShareView>(`api/docs/${id}/members`, json(body)),
  link: (id: string, body: { link?: LinkScope; role?: "view" | "edit"; password?: string | boolean | null; inherit?: boolean }) =>
    req<ShareView>(`api/docs/${id}/share`, json(body, "PUT")),
  sensitive: (id: string) => req<{ items: Sensitive[] }>(`api/docs/${id}/sensitive`).then((r) => r.items),
  stop: (id: string) => req<ShareView>(`api/docs/${id}/share/stop`, json({})),
  unlock: (id: string, password: string) => req<ShareView>(`api/docs/${id}/unlock`, json({ password })),
  request: (id: string, role: Role, text?: string) => req<{ sent?: boolean; already?: boolean }>(`api/docs/${id}/request`, json({ role, text })),
  groups: () => req<{ groups: Group[] }>("api/groups").then((r) => r.groups),
  createGroup: (name: string, members: { id: string; label: string }[]) => req<Group>("api/groups", json({ name, members })),
  updateGroup: (id: string, body: { name?: string; members?: { id: string; label: string }[] }) => req<Group>(`api/groups/${id}`, json(body, "PUT")),
  removeGroup: (id: string) => req<{ removed: string }>(`api/groups/${id}`, { method: "DELETE" }),
};

const copy = (text: string, okMsg = ui("链接已复制")) =>
  void copyText(text).then((ok) => toast(ok ? okMsg : ui("复制失败"), ok ? "ok" : "error"));

function MemberAvatar({ m }: { m: { kind: string; id: string; label: string } }) {
  if (m.kind === "group") return <span className="sh-group-avatar"><I.user size={14} /></span>;
  return <Avatar name={memberName(m)} color={colorFor(m.id)} size={28} />;
}

function RoleButton({ role, options, onPick, onRemove, disabled }: { role: Role; options: Role[]; onPick: (r: Role) => void; onRemove?: () => void; disabled?: boolean }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  if (disabled) return <span className="sh-role muted">{ROLE_NAMES[role]}</span>;
  const items: MenuEntry[] = [
    ...options.map((r) => ({ label: ROLE_NAMES[r], checked: r === role, onClick: () => onPick(r) }) as MenuEntry),
    ...(onRemove ? ["-" as const, { label: ui("移除"), danger: true, onClick: onRemove } as MenuEntry] : []),
  ];
  return (
    <>
      <button className="sh-role" onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}>
        {ROLE_NAMES[role]} <I.chevronDown size={12} />
      </button>
      {anchor && <Menu anchor={anchor} items={items} onClose={() => setAnchor(null)} />}
    </>
  );
}

function QrCode({ text }: { text: string }) {
  const path = useMemo(() => {
    const cells = toQR(text);
    const size = Math.sqrt(cells.length);
    let d = "";
    cells.forEach((on, i) => { if (on) d += `M${(i % size) + 4} ${Math.floor(i / size) + 4}h1v1h-1z`; });
    return { d, size: size + 8 };
  }, [text]);
  // 深色模式下也用白底黑码，扫码软件认得。
  return (
    <svg role="img" aria-label={ui("文档链接二维码")} width={176} height={176} viewBox={`0 0 ${path.size} ${path.size}`} shapeRendering="crispEdges">
      <path fill="#fff" d={`M0 0h${path.size}v${path.size}H0z`} />
      <path fill="#000" d={path.d} />
    </svg>
  );
}

// ---------- 分享对话框 ----------

export function ShareDialog({ doc, onClose, isFolder, canExport }: { doc: DocMeta; onClose: () => void; isFolder?: boolean; canExport: boolean }) {
  const [view, setView] = useState<ShareView | null>(null);
  const [cands, setCands] = useState<Candidates | null>(null);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<{ kind: "user" | "group"; id: string; label: string }[]>([]);
  const [addRole, setAddRole] = useState<Role>("edit");
  const [roleAnchor, setRoleAnchor] = useState<HTMLElement | null>(null);
  const [linkAnchor, setLinkAnchor] = useState<HTMLElement | null>(null);
  const [linkRoleAnchor, setLinkRoleAnchor] = useState<HTMLElement | null>(null);
  const [groups, setGroups] = useState(false);
  const [sensitive, setSensitive] = useState<Sensitive[]>([]);
  const [address, setAddress] = useState<PublicAddress | null>(null);
  // 选了「互联网上获得链接的人」但还没有域名。只记在这个窗口里，域名可用后再真正公开，不会留到以后悄悄生效。
  const [wanted, setWanted] = useState(false);
  const anyone = view?.link.link === "anyone";
  const [qr, setQr] = useState<HTMLElement | null>(null);
  const ready = usable(address);
  // 只用网关给的地址，不用当前窗口的（路径里有会话）。没有域名时给能在 PAC 对话里点开的链接。
  const link = ready ? browserLink(doc.id) : null;

  const load = () => shareApi.get(doc.id).then(setView, (e) => toast(e.message, "error"));
  useEffect(() => {
    void load();
    shareApi.candidates().then(setCands, () => {});
    publicAddress().then(setAddress, () => setAddress({ url: null, state: "unknown", setupUrl: null }));
    shareApi.sensitive(doc.id).then(setSensitive, () => {});
  }, [doc.id]);

  const manage = view?.role === "manage";
  const run = async (p: Promise<ShareView>, ok?: string) => {
    try {
      setView(await p);
      if (ok) toast(ok);
    } catch (e) {
      toast(e instanceof Error ? e.message : ui("操作失败"), "error");
    }
  };

  // 去官网设置域名后回到这里，链接自动出现。
  const waiting = !!address && !ready && (wanted || anyone || address.state !== "unknown");
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => { if (!document.hidden) publicAddress().then(setAddress, () => {}); }, 4000);
    return () => clearInterval(timer);
  }, [waiting]);
  const canPublish = wanted && usable(address);
  useEffect(() => {
    if (!canPublish) return;
    setWanted(false);
    void run(shareApi.link(doc.id, { link: "anyone" }), ui("链接分享已更新"));
  }, [canPublish, doc.id]);

  const options = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!cands || !q) return [];
    const taken = new Set([...(view?.members ?? []).map((m) => `${m.kind}:${m.id}`), ...picked.map((m) => `${m.kind}:${m.id}`)]);
    const list = [
      ...cands.groups.map((g) => ({ kind: "group" as const, id: g.id, label: g.label, hint: ui("用户组 · {0} 人", g.size) })),
      ...cands.people.map((p) => ({ kind: "user" as const, id: p.id, label: p.label ?? p.id, hint: p.id })),
    ];
    const hits = list.filter((o) => !taken.has(`${o.kind}:${o.id}`) && (memberName(o).toLowerCase().includes(q) || o.id.toLowerCase().includes(q)));
    // 不认识的名字也能直接添加（按 PAC 用户 id）
    if (!hits.some((h) => h.kind === "user" && h.id === query.trim()) && /^[\w.@-]{2,64}$/.test(query.trim())) {
      hits.push({ kind: "user", id: query.trim(), label: query.trim(), hint: ui("按用户 id 添加") });
    }
    return hits.slice(0, 8);
  }, [cands, query, view, picked]);

  const add = async () => {
    if (!picked.length) return;
    await run(shareApi.members(doc.id, { add: picked.map((p) => ({ ...p, role: addRole })) }), ui("已添加 {0} 位协作者", picked.length));
    setPicked([]);
    setQuery("");
  };

  const stop = async () => {
    const ok = await confirmDialog({
      title: ui("停止分享？"),
      body: ui("将关闭链接分享，并移除这篇文档上添加的所有协作者。上级文件夹给的权限需要到文件夹上修改。"),
      ok: ui("停止分享"),
      danger: true,
    });
    if (ok) await run(shareApi.stop(doc.id), ui("已停止分享"));
  };

  const l = view?.link;
  const scope = wanted ? "anyone" : l?.link ?? "closed";
  const password = anyone && l?.hasPassword ? l.password : null;
  const copyLink = () => link
    ? copy(password ? ui("{0}\n访问密码：{1}", link, password) : link, password ? ui("链接和密码已复制") : ui("链接已复制"))
    : copy(appLinkText(doc.id, doc.title), ui("已复制，发到 PAC 对话里可以点开"));
  const linkRole = l && (manage ? (
    <button className="sh-role" onClick={(e) => setLinkRoleAnchor(linkRoleAnchor ? null : e.currentTarget)}>
      {l.role === "edit" ? ui("可编辑") : ui("可阅读")} <I.chevronDown size={12} />
    </button>
  ) : <span className="sh-role muted">{l.role === "edit" ? ui("可编辑") : ui("可阅读")}</span>);
  const own = view?.members.filter((m) => !m.inherited) ?? [];
  const inherited = view?.members.filter((m) => m.inherited) ?? [];

  return (
    <Modal title={ui("分享「{0}」", doc.title || ui("未命名文档"))} onClose={onClose} width={560} className="share-dialog">
      {!view ? (
        <div className="muted sh-loading">{ui("加载中…")}</div>
      ) : (
        <div className="sh-body">
          {manage && (
            <div className="sh-invite">
              <div className="sh-invite-box">
                {picked.map((p) => (
                  <span key={`${p.kind}:${p.id}`} className="sh-chip">
                    {p.label}
                    <button aria-label={ui("移除")} onClick={() => setPicked(picked.filter((x) => x !== p))}>✕</button>
                  </span>
                ))}
                <input
                  aria-label={ui("添加协作者")}
                  placeholder={picked.length ? "" : ui("用户名、用户 ID 或用户组")}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
                    if (e.key === "Escape" && query) {
                      e.preventDefault();
                      e.stopPropagation();
                      setQuery("");
                    }
                    if (e.key === "Enter" && options[0]) {
                      e.preventDefault();
                      setPicked([...picked, options[0]]);
                      setQuery("");
                    }
                    if (e.key === "Backspace" && !query && picked.length) setPicked(picked.slice(0, -1));
                  }}
                />
                {options.length > 0 && (
                  <div className="sh-suggest" role="listbox" aria-label={ui("协作者候选")}>
                    {options.map((o) => (
                      <button key={`${o.kind}:${o.id}`} role="option" className="sh-suggest-item"
                        onClick={() => { setPicked([...picked, o]); setQuery(""); }}>
                        <MemberAvatar m={o} />
                        <span className="sh-name">{memberName(o)}</span>
                        <span className="muted">{o.hint}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <button className="sh-role" aria-haspopup="menu" aria-expanded={!!roleAnchor}
                onClick={(e) => setRoleAnchor(roleAnchor ? null : e.currentTarget)}>
                {ROLE_NAMES[addRole]} <I.chevronDown size={12} />
              </button>
              {roleAnchor && (
                <Menu anchor={roleAnchor} onClose={() => setRoleAnchor(null)}
                  items={(["view", "edit", "manage"] as Role[]).map((r) => ({ label: ROLE_NAMES[r], checked: r === addRole, onClick: () => setAddRole(r) }))} />
              )}
              <button className="btn primary" disabled={!picked.length} onClick={add}>{ui("添加")}</button>
            </div>
          )}

          <div className="sh-section-title">
            {ui("协作者")}
            {manage && <button className="link-btn" onClick={() => setGroups(true)}>{ui("管理用户组")}</button>}
          </div>
          <div className="sh-members">
            {view.owner && (
              <div className="sh-member">
                <MemberAvatar m={{ kind: "user", id: view.owner.id, label: view.owner.label ?? view.owner.id }} />
                <span className="sh-name">{memberName(view.owner)}</span>
                <span className="sh-role muted">{ui("所有者")}</span>
              </div>
            )}
            {own.map((m) => (
              <div key={`${m.kind}:${m.id}`} className="sh-member" data-member={m.id}>
                <MemberAvatar m={m} />
                <span className="sh-name">{memberName(m)}{m.kind === "group" && <span className="muted">{ui("· 用户组 {0} 人", m.groupSize ?? 0)}</span>}</span>
                <RoleButton role={m.role} options={["view", "edit", "manage"]} disabled={!manage}
                  onPick={(r) => void run(shareApi.members(doc.id, { update: [{ kind: m.kind, id: m.id, role: r }] }), ui("权限已更新"))}
                  onRemove={() => void run(shareApi.members(doc.id, { remove: [{ kind: m.kind, id: m.id }] }), ui("已移除"))} />
              </div>
            ))}
            {inherited.map((m) => (
              <div key={`i:${m.kind}:${m.id}`} className="sh-member inherited" title={ui("继承自上级文件夹「{0}」", m.fromTitle ?? "")}>
                <MemberAvatar m={m} />
                <span className="sh-name">{memberName(m)}<span className="muted"> {ui("· 来自「{0}」", m.fromTitle || ui("未命名文档"))}</span></span>
                <span className="sh-role muted">{ROLE_NAMES[m.role]}</span>
              </div>
            ))}
            {!view.owner && !own.length && !inherited.length && <div className="muted sh-empty">{ui("还没有协作者")}</div>}
          </div>

          {sensitive.length > 0 && (
            <div className="sh-sensitive" data-testid="share-sensitive">
              <I.lock size={14} />
              <span>
                {ui("文档可能包含敏感信息：{0}。对外分享前请确认已脱敏。", sensitive.map((x) => ui("{0}（{1}）", sensitiveName(x), x.samples.join(listSeparator) + (x.count > x.samples.length ? "…" : ""))).join(listSeparator))}
              </span>
            </div>
          )}
          <div className="sh-section-title">{ui("链接分享")}{isFolder && <span className="muted">{ui("（应用到所有子文档）")}</span>}</div>
          {l && (
            <div className="sh-link">
              <span className={`sh-link-icon ${scope}`}>{scope === "closed" ? <I.lock size={16} /> : <I.link size={16} />}</span>
              <div className="sh-link-main">
                <div className="sh-link-row">
                  {manage ? (
                    <button className="sh-scope" onClick={(e) => setLinkAnchor(linkAnchor ? null : e.currentTarget)}>
                      {LINK_NAMES[scope]} <I.chevronDown size={12} />
                    </button>
                  ) : <span className="sh-scope">{LINK_NAMES[scope]}</span>}
                  {scope === "anyone" ? <span className="sh-role muted">{ui("可阅读")}</span> : scope !== "closed" && linkRole}
                </div>
                <div className="muted sh-link-desc">
                  {LINK_DESC[scope]}
                  {l.inherited && <> {ui("· 继承自「{0}」", l.fromTitle || ui("上级文件夹"))}</>}
                </div>
                {scope === "anyone" && (
                  <div className="sh-link-row sh-internal">
                    <span className="muted">{ui("组织内获得链接的人")}</span>
                    {linkRole}
                  </div>
                )}
                {linkAnchor && (
                  <Menu anchor={linkAnchor} onClose={() => setLinkAnchor(null)} items={[
                    ...(["closed", "org", "anyone"] as LinkScope[]).map((s) => ({
                      label: LINK_NAMES[s], hint: LINK_DESC[s], checked: s === scope,
                      onClick: async () => {
                        // 包含敏感信息时，对外分享前再确认一次
                        if (s === "anyone" && sensitive.length && !(await confirmDialog({
                          title: ui("文档包含敏感信息"),
                          body: ui("检测到{0}。开启后，互联网上获得链接的人都能看到这些信息，确定继续？", sensitive.map((x) => ui("{0} {1} 处", sensitiveName(x), x.count)).join(listSeparator)),
                          ok: ui("仍然开启"),
                          danger: true,
                        }))) return;
                        // 没有域名时先不公开，等域名可用。
                        if (s === "anyone" && !usable(address)) return setWanted(true);
                        setWanted(false);
                        if (s === l.link) return;
                        await run(shareApi.link(doc.id, { link: s }), s === "closed" ? ui("已关闭链接分享") : ui("链接分享已更新"));
                      },
                    }) as MenuEntry),
                    ...(!l.inherited || l.default ? [] : ["-" as const, { label: ui("恢复继承上级设置"), onClick: () => void run(shareApi.link(doc.id, { inherit: true })) } as MenuEntry]),
                  ]} />
                )}
                {linkRoleAnchor && (
                  <Menu anchor={linkRoleAnchor} onClose={() => setLinkRoleAnchor(null)} items={(["view", "edit"] as const).map((r) => ({
                    label: r === "edit" ? ui("可编辑") : ui("可阅读"), checked: r === l.role, onClick: () => void run(shareApi.link(doc.id, { role: r }), ui("链接权限已更新")),
                  }))} />
                )}
                {l.link === "anyone" && manage && (
                  <label className="sh-password">
                    <input type="checkbox" checked={l.hasPassword}
                      onChange={(e) => void run(shareApi.link(doc.id, { password: e.target.checked ? true : null }), e.target.checked ? ui("已开启密码保护") : ui("已关闭密码保护"))} />
                    {ui("密码保护")}
                    {l.hasPassword && l.password && (
                      <>
                        <code className="sh-pw" data-testid="share-password">{l.password}</code>
                        <button className="link-btn" onClick={(e) => { e.preventDefault(); void run(shareApi.link(doc.id, { password: true }), ui("已更换密码")); }}>{ui("换一个")}</button>
                      </>
                    )}
                  </label>
                )}
              </div>
            </div>
          )}
          {address && !ready && (
            <div className="sh-domain" role="status" data-testid="share-no-public">
              <div>{address.state === "pending" ? ui("域名正在生效，请稍候") : address.state === "error" ? ui("这台电脑的域名暂时不可用") : address.state === "none" ? ui("设置域名后，链接可以在浏览器里打开") : ui("暂时没有可以在浏览器里打开的链接")}</div>
              <div className="muted">
                {address.state === "pending" ? ui("域名生效后，这里会自动给出链接。") : address.state === "error" ? ui("请在官网的电脑页面检查域名设置。恢复后链接就能打开。")
                  : address.setupUrl ? ui("{0}设置好后，这里会自动给出链接。", wanted || anyone ? ui("别人通过这个域名打开链接，不用登录。") : ui("设置域名不会公开文档，谁能看仍由上面的权限决定。"))
                    : ui("请在官网「我的电脑」里设置域名，再回到这里。")}
              </div>
              {address.state !== "pending" && address.setupUrl && <a className="btn primary" href={address.setupUrl} target="_blank" rel="noreferrer">{address.state === "error" ? ui("检查域名") : ui("设置域名")}</a>}
            </div>
          )}
          {!wanted && address && <div className="sh-copy">
            {link ? <>
              <input readOnly value={link} aria-label={ui("文档链接")} data-testid="share-link" onFocus={(e) => e.target.select()} />
              <button className="btn" title={ui("二维码")} aria-label={ui("二维码")} aria-expanded={!!qr} onClick={(e) => setQr(qr ? null : e.currentTarget)}><I.qr size={16} /></button>
              <button className="btn primary" onClick={copyLink}><I.link size={14} /> {password ? ui("复制链接和密码") : ui("复制链接")}</button>
            </> : <>
              <span className="sh-copy-note muted">{ui("现在可以先在 PAC 里分享：把链接发到 PAC 对话，点开就是这篇文档。")}</span>
              <button className="btn" onClick={copyLink}><I.link size={14} /> {ui("复制 PAC 内链接")}</button>
            </>}
          </div>}
          {link && !wanted && !anyone && <div className="muted sh-link-note">{scope === "closed" ? ui("打开后需要登录 PAC，只有协作者能看到内容。") : ui("打开后需要登录 PAC，能访问这台云电脑的人才能看到内容。")}</div>}
          {qr && link && (
            <Popover anchor={qr} placement="top-start" className="sh-qr" onClose={() => setQr(null)}>
              <QrCode text={link} />
              <span className="muted">{password ? ui("用手机扫码，再输入访问密码") : ui("用手机扫码打开")}</span>
            </Popover>
          )}

          <div className="sh-foot">
            {canExport && <>
              <span className="muted">{ui("发给外部的人：")}</span>
              <button className="link-btn" onClick={() => void downloadUrl(api.exportUrl(doc.id, "docx"), `${safeFilename(doc.title)}.docx`)}>{ui("下载 Word")}</button>
              <button className="link-btn" onClick={() => void downloadUrl(api.exportUrl(doc.id, "markdown"), `${safeFilename(doc.title)}.md`)}>{ui("下载 Markdown")}</button>
              <button className="link-btn" onClick={() => { onClose(); printDoc(true); }}>{ui("导出 PDF")}</button>
            </>}
            {manage && (own.length > 0 || l?.link !== "closed") && (
              <button className="link-btn danger sh-stop" onClick={stop}>{ui("停止分享")}</button>
            )}
          </div>
        </div>
      )}
      {groups && <GroupsDialog people={cands?.people ?? []} onClose={() => { setGroups(false); shareApi.candidates().then(setCands, () => {}); void load(); }} />}
    </Modal>
  );
}

// ---------- 用户组 ----------

export function GroupsDialog({ people, onClose }: { people: Visitor[]; onClose: () => void }) {
  const [list, setList] = useState<Group[] | null>(null);
  const [editing, setEditing] = useState<{ id?: string; name: string; members: { id: string; label: string }[] } | null>(null);
  const [q, setQ] = useState("");
  const load = () => shareApi.groups().then(setList, () => setList([]));
  useEffect(() => void load(), []);

  const save = async () => {
    if (!editing) return;
    try {
      if (editing.id) await shareApi.updateGroup(editing.id, { name: editing.name, members: editing.members });
      else await shareApi.createGroup(editing.name, editing.members);
      toast(editing.id ? ui("用户组已更新") : ui("已创建用户组"));
      setEditing(null);
      await load();
    } catch (e) {
      toast(e instanceof Error ? e.message : ui("保存失败"), "error");
    }
  };

  const hits = editing && q.trim()
    ? [
        ...people.filter((p) => !editing.members.some((m) => m.id === p.id) && `${memberName(p)} ${p.id}`.toLowerCase().includes(q.trim().toLowerCase())),
        ...(/^[\w.@-]{2,64}$/.test(q.trim()) && !people.some((p) => p.id === q.trim()) ? [{ kind: "user", id: q.trim(), label: q.trim() } as Visitor] : []),
      ].slice(0, 6)
    : [];

  return (
    <Modal title={ui("用户组")} onClose={onClose} width={480} className="groups-dialog">
      {editing ? (
        <div className="sh-group-edit">
          <input className="sh-input" placeholder={ui("用户组名称")} value={editing.name} autoFocus onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
          <div className="sh-section-title">{ui("成员（{0}）", editing.members.length)}</div>
          <div className="sh-invite-box">
            {editing.members.map((m) => (
              <span key={m.id} className="sh-chip">{memberName(m)}
                <button aria-label={ui("移除")} onClick={() => setEditing({ ...editing, members: editing.members.filter((x) => x.id !== m.id) })}>✕</button>
              </span>
            ))}
            <input placeholder={ui("输入用户名或 id 添加成员")} value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          {hits.length > 0 && (
            <div className="sh-suggest static">
              {hits.map((p) => (
                <button key={p.id} className="sh-suggest-item" onClick={() => { setEditing({ ...editing, members: [...editing.members, { id: p.id, label: p.label ?? p.id }] }); setQ(""); }}>
                  <MemberAvatar m={{ kind: "user", id: p.id, label: p.label ?? p.id }} />
                  <span className="sh-name">{memberName(p)}</span>
                  <span className="muted">{p.id}</span>
                </button>
              ))}
            </div>
          )}
          <div className="sh-group-actions">
            <button className="btn" onClick={() => setEditing(null)}>{ui("取消")}</button>
            <button className="btn primary" disabled={!editing.name.trim()} onClick={save}>{ui("保存")}</button>
          </div>
        </div>
      ) : (
        <div className="sh-groups">
          {list === null ? <div className="muted">{ui("加载中…")}</div> : !list.length ? <div className="muted sh-empty">{ui("还没有用户组。用户组可以一次添加为协作者，组里的成员变化会自动生效。")}</div> : list.map((g) => (
            <div key={g.id} className="sh-member">
              <MemberAvatar m={{ kind: "group", id: g.id, label: g.name }} />
              <span className="sh-name">{g.name}<span className="muted">{ui("· {0} 人", g.members.length)}</span></span>
              <button className="link-btn" onClick={() => setEditing({ id: g.id, name: g.name, members: g.members })}>{ui("编辑")}</button>
              <button className="link-btn danger" onClick={async () => {
                if (!(await confirmDialog({ title: ui("删除用户组「{0}」？", g.name), body: ui("用户组作为协作者获得的权限会一并移除。"), ok: ui("删除"), danger: true }))) return;
                try { await shareApi.removeGroup(g.id); await load(); } catch (e) { toast(e instanceof Error ? e.message : ui("删除失败"), "error"); }
              }}>{ui("删除")}</button>
            </div>
          ))}
          <button className="btn sh-new-group" onClick={() => setEditing({ name: "", members: [] })}><I.plus size={14} /> {ui("新建用户组")}</button>
        </div>
      )}
    </Modal>
  );
}

// ---------- 无权访问 / 输入密码 ----------

export function NoAccess({ docId, info, onUnlocked, onHome }: { docId: string; info: { password?: boolean; owner?: Visitor | null; requestable?: boolean }; onUnlocked: () => void; onHome: () => void }) {
  const [pw, setPw] = useState("");
  const [err, setErr] = useState("");
  const [sent, setSent] = useState(false);
  const [role, setRole] = useState<Role>("view");
  if (info.password) {
    return (
      <div className="no-access" data-testid="doc-password">
        <div className="no-access-icon"><I.lock size={32} /></div>
        <h2>{ui("这篇文档设置了访问密码")}</h2>
        <form className="no-access-form" onSubmit={async (e) => {
          e.preventDefault();
          try {
            await shareApi.unlock(docId, pw);
            onUnlocked();
          } catch (e) {
            setErr(e instanceof Error ? e.message : ui("密码不正确"));
          }
        }}>
          <input className="sh-input" placeholder={ui("请输入访问密码")} value={pw} autoFocus onChange={(e) => { setPw(e.target.value); setErr(""); }} />
          <button className="btn primary" disabled={!pw.trim()}>{ui("确定")}</button>
        </form>
        {err && <div className="no-access-err">{err}</div>}
      </div>
    );
  }
  return (
    <div className="no-access" data-testid="doc-no-access">
      <div className="no-access-icon"><I.lock size={32} /></div>
      <h2>{ui("你没有这篇文档的访问权限")}</h2>
      {info.owner && <p className="muted">{ui("所有者：{0}", memberName(info.owner))}</p>}
      {info.requestable && (sent ? <p className="muted">{ui("申请已发送，所有者同意后即可访问")}</p> : (
        <div className="no-access-form">
          <select className="sh-input" value={role} onChange={(e) => setRole(e.target.value as Role)}>
            <option value="view">{ui("申请阅读权限")}</option>
            <option value="edit">{ui("申请编辑权限")}</option>
          </select>
          <button className="btn primary" onClick={async () => {
            try { await shareApi.request(docId, role); setSent(true); toast(ui("申请已发送")); } catch (e) { toast(e instanceof Error ? e.message : ui("发送失败"), "error"); }
          }}>{ui("申请权限")}</button>
        </div>
      ))}
      <button className="link-btn" onClick={onHome}>{ui("返回主页")}</button>
    </div>
  );
}
