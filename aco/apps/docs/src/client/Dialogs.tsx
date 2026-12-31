import { ui, uiLocale } from "./i18n.js";
import { readDocumentLink } from "./documentLinks.js";
import { blockAnchor } from "../shared/links.js";
// 对话框：搜索（⌘K）、模板、快捷键、文档信息与字数、移动到。（分享在 sharing.tsx）

import React, { useEffect, useMemo, useState } from "react";
import type { Editor } from "@tiptap/react";
import { api, type DocMeta, type CustomTemplate, type SearchHit, type Visitor } from "./api.js";
import { mapFileTypes } from "@t3tools/pac-mindmap/library";
import { I } from "./icons.js";
import { Modal, confirmDialog, relTime, fullTime, toast, MOD, Avatar } from "./ui.js";
import { WhoAvatar, WhoName, whoName } from "./agents.js";
import { TEMPLATES, TEMPLATE_GROUPS, coverStyle, type Template } from "./data.js";
import { buildTree, type TreeNode } from "./DocTree.js";
import { DocInfoPeople } from "./settings.js";

export function DocIcon({ doc, size = 16 }: { doc: Pick<DocMeta, "icon" | "isFolder"> | null | undefined; size?: number }) {
  if (doc?.isFolder) return <I.folder className="folder-icon" size={size} />;
  if (doc?.icon) return <span className="doc-emoji" style={{ fontSize: size * 0.95, width: size, height: size }}>{doc.icon}</span>;
  return <I.docBlue size={size} />;
}

// ---------- 搜索 ----------

function highlight(text: string, q: string) {
  if (!q) return text;
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return text;
  return (
    <>
      {text.slice(0, i)}
      <mark>{text.slice(i, i + q.length)}</mark>
      {text.slice(i + q.length)}
    </>
  );
}

export function SearchModal({
  docs,
  visitor,
  phone,
  initial = "",
  initialAdvanced = false,
  onOpen,
  onClose,
}: {
  docs: DocMeta[];
  visitor: Visitor;
  initial?: string;
  initialAdvanced?: boolean;
  phone?: boolean;
  onOpen: (id: string, blockId?: string | null) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState(initial);
  const [advanced, setAdvanced] = useState(initialAdvanced);
  const [tab, setTab] = useState<"all" | "doc" | "template">("all");
  const [emptyTab, setEmptyTab] = useState<"viewed" | "edited">("viewed");
  const [onlyMine, setOnlyMine] = useState(false);
  const [ownerQ, setOwnerQ] = useState("");
  const [folderQ, setFolderQ] = useState("");
  const [rangeDays, setRangeDays] = useState<0 | 1 | 7 | 30 | 90>(0);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [sel, setSel] = useState(0);
  const [completed, setCompleted] = useState("");
  const [failed, setFailed] = useState("");
  const [retry, setRetry] = useState(0);
  const [filtersOpen, setFiltersOpen] = useState(initialAdvanced);
  useEffect(() => {
    setCompleted("");
    setFailed("");
    if (!q.trim() || readDocumentLink(q)) return setHits([]);
    let live = true;
    const t = setTimeout(() => {
      api.search(q).then((h) => {
        if (!live) return;
        setHits(h);
        setCompleted(q);
      }, () => {
        if (!live) return;
        setHits([]);
        setFailed(q);
      });
    }, 120);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q, retry]);
  const byId = useMemo(() => new Map(docs.map((d) => [d.id, d])), [docs]);
  const hasFilters = tab !== "all" || onlyMine || !!ownerQ.trim() || !!folderQ.trim() || rangeDays > 0;
  const clearAll = () => {
    setQ("");
    setTab("all");
    setOnlyMine(false);
    setOwnerQ("");
    setFolderQ("");
    setRangeDays(0);
  };
  const matchesFilters = useMemo(() => {
    const oq = ownerQ.trim().toLowerCase();
    const fq = folderQ.trim().toLowerCase();
    const now = Date.now();
    return (d?: DocMeta) => {
      if (!d || d.shortcutOf) return false;
      if (tab === "doc" && d.isTemplate) return false;
      if (tab === "template" && !d.isTemplate) return false;
      const owner = d.owner ?? d.createdBy;
      if (onlyMine && !(owner?.id === visitor.id && owner?.kind === visitor.kind)) return false;
      if (oq && !whoName(owner).toLowerCase().includes(oq)) return false;
      if (fq) {
        let cur = d.parentId ? byId.get(d.parentId) : undefined;
        const seen = new Set<string>();
        let hit = false;
        while (cur && !seen.has(cur.id)) {
          seen.add(cur.id);
          if ((cur.title || ui("未命名文档")).toLowerCase().includes(fq)) {
            hit = true;
            break;
          }
          cur = cur.parentId ? byId.get(cur.parentId) : undefined;
        }
        if (!hit) return false;
      }
      if (rangeDays > 0) {
        const ts = Date.parse(d.viewedAt ?? d.updatedAt ?? "");
        if (!Number.isFinite(ts) || now - ts > rangeDays * 86400_000) return false;
      }
      return true;
    };
  }, [tab, onlyMine, ownerQ, folderQ, rangeDays, visitor.id, visitor.kind, byId]);

  const recent = useMemo(() => {
    const key = (d: DocMeta) => (emptyTab === "edited" ? d.updatedAt : d.viewedAt ?? d.updatedAt);
    return docs
      .filter((d) => matchesFilters(d))
      .sort((a, b) => String(key(b)).localeCompare(String(key(a))))
      .slice(0, advanced ? 30 : 8);
  }, [docs, matchesFilters, emptyTab, advanced]);

  const groupedHits = useMemo(() => {
    const map = new Map<string, SearchHit>();
    for (const h of hits) {
      if (!matchesFilters(byId.get(h.docId))) continue;
      const prev = map.get(h.docId);
      if (!prev) map.set(h.docId, h);
      else if (prev.blockId === null && h.blockId !== null) {
        map.set(h.docId, h);
      }
    }
    return [...map.values()];
  }, [hits, matchesFilters, byId]);

  const metaLine = (d?: DocMeta) => {
    if (!d) return "";
    const owner = whoName(d.owner ?? d.createdBy);
    const openPart = d.viewedAt ? ui("打开于 {0}", relTime(d.viewedAt)) : "";
    const editPart = d.updatedAt ? ui("修改于 {0}", relTime(d.updatedAt)) : "";
    return [ui("所有者: {0}", owner), openPart, editPart].filter(Boolean).join(" · ");
  };

  const ref = readDocumentLink(q);
  const waiting = phone && !ref && !!q.trim() && completed !== q && failed !== q;
  const unavailable = phone && !!q.trim() && failed === q;
  const rows = waiting || unavailable ? [] : ref
    ? [{ ...ref, title: byId.get(ref.id)?.title || ui("打开文档"), snippet: ui("在当前云电脑上打开"), doc: byId.get(ref.id) }]
    : q.trim()
    ? groupedHits.map((h) => ({ id: h.docId, blockId: blockAnchor(h.blockId, h.topicId), title: h.title, snippet: h.snippet === h.title ? "" : h.snippet, doc: byId.get(h.docId) }))
    : recent.map((d) => ({ id: d.id, blockId: null as string | null, title: d.title, snippet: "", doc: d }));

  useEffect(() => setSel(0), [q, rows.length, advanced, tab, emptyTab]);

  const listEl = (
    <div className="search-results">
      {waiting && <div className="pd-empty" role="status">{ui("正在搜索…")}</div>}
      {unavailable && <div className="pd-empty" role="alert">
        {ui("搜索失败")}<button className="pd-button pd-retry" onClick={() => { setFailed(""); setRetry((v) => v + 1); }}>{ui("重试")}</button>
      </div>}
      {!waiting && !unavailable && rows.length === 0 && <div className="panel-empty small">{q.trim() || hasFilters ? ui("没有找到相关内容") : ui("还没有打开过文档")}</div>}
      {rows.map((r, i) => (
        <div
          key={`${r.id}-${r.blockId ?? "doc"}-${i}`}
          className={`search-row ${i === sel ? "active" : ""}`}
          onMouseEnter={() => setSel(i)}
          onClick={() => {
            onOpen(r.id, r.blockId);
            onClose();
          }}
        >
          <DocIcon doc={r.doc} size={20} />
          <div className="search-row-text">
            <div className="search-row-title">
              {highlight(r.title || ui("未命名文档"), q.trim())}
              {r.doc?.isTemplate && <span className="tpl-tag">{ui("模板")}</span>}
            </div>
            {r.snippet && <div className="search-row-sub">{highlight(r.snippet, q.trim())}</div>}
            <div className="search-row-meta">{metaLine(r.doc)}</div>
          </div>
        </div>
      ))}
      {advanced && rows.length > 0 && <div className="search-end">{ui("已显示所有的结果")}</div>}
    </div>
  );

  return (
    <Modal onClose={onClose} width={advanced ? 840 : 620} className={`search-modal${advanced ? " advanced" : ""}`}>
      <div className="search-input">
        <I.search size={18} />
        <input
          autoFocus
          placeholder={phone ? ui("搜索文档或粘贴链接") : ui("搜索")}
          aria-label={ui("搜索文档")}
          enterKeyHint="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setSel((s) => Math.min(rows.length - 1, s + 1));
            }
            if (e.key === "ArrowUp") {
              e.preventDefault();
              setSel((s) => Math.max(0, s - 1));
            }
            if (e.key === "Enter" && !e.nativeEvent.isComposing && phone && advanced && filtersOpen) {
              setFiltersOpen(false);
              e.currentTarget.blur();
              return;
            }
            if (e.key === "Enter" && !e.nativeEvent.isComposing && rows[sel]) {
              onOpen(rows[sel].id, rows[sel].blockId);
              onClose();
            }
          }}
        />
        {(q || hasFilters) && (
          <button type="button" className="search-clear" onClick={clearAll}>
            {ui("清除")}
          </button>
        )}
        {phone ? (
          <button type="button" className="pd-button pd-cancel" title={ui("关闭")} onClick={onClose}>{ui("取消")}</button>
        ) : !advanced ? (
          <>
            <button type="button" className="icon-btn small" title={ui("高级搜索")} data-testid="search-advanced-btn" onClick={() => setAdvanced(true)}>
              <I.advFilter size={16} />
            </button>
            <kbd>Esc</kbd>
            <button type="button" className="icon-btn touch-close" title={ui("关闭")} onClick={onClose}>
              <I.close />
            </button>
          </>
        ) : (
          <button type="button" className="icon-btn small" title={ui("关闭")} onClick={onClose}>
            <I.close size={16} />
          </button>
        )}
      </div>

      {!advanced ? (
        <>
          {(phone || !q.trim()) && (
            <button type="button" className="search-adv-entry" onClick={() => { setAdvanced(true); setFiltersOpen(true); }}>
              <span className="search-adv-badge"><I.search size={14} /></span>
              <span>{ui("高级搜索")}</span>
            </button>
          )}
          <div className="search-section">{waiting || unavailable ? ui("搜索结果") : q.trim() ? ui("搜索结果({0})", rows.length) : ui("最近浏览")}</div>
          {listEl}
          {!q.trim() && (
            <button type="button" className="search-foot" onClick={() => setAdvanced(true)}>
              <I.history size={14} />
              <span>{ui("在高级搜索查看更多最近浏览页面")}<span className="search-shortcut">{ui("（{0}）", MOD + " + Shift + F")}</span></span>
            </button>
          )}
        </>
      ) : (
        <>
          <div className="search-type-tabs" role="tablist">
            {([["all", ui("全部")], ["doc", ui("文档")], ["template", ui("模板")]] as const).map(([k, label]) => (
              <button
                key={k}
                type="button"
                role="tab"
                aria-selected={tab === k}
                className={tab === k ? "on" : ""}
                onClick={() => setTab(k)}
              >
                {label}
              </button>
            ))}
          </div>
          {phone && <button className="pd-button pd-filter-switch" aria-expanded={filtersOpen}
            onClick={() => setFiltersOpen(!filtersOpen)}>
            <I.filter size={19} />{filtersOpen ? ui("查看结果") : hasFilters ? ui("修改筛选") : ui("筛选")}
          </button>}
          <div className="search-adv-body">
            {(!phone || !filtersOpen) && <div className="search-adv-main">
              {!q.trim() ? (
                <div className="search-empty-tabs">
                  <button type="button" className={emptyTab === "viewed" ? "on" : ""} onClick={() => setEmptyTab("viewed")}>
                    {ui("最近浏览")}
                  </button>
                  <button type="button" className={emptyTab === "edited" ? "on" : ""} onClick={() => setEmptyTab("edited")}>
                    {ui("最近编辑")}
                  </button>
                </div>
              ) : (
                <div className="search-section">{waiting || unavailable ? ui("搜索结果") : ui("搜索结果({0})", rows.length)}</div>
              )}
              {listEl}
            </div>}
            {(!phone || filtersOpen) && <aside className="search-adv-filters">
              <div className="search-filter-group">
                <div className="search-filter-label">{ui("所有者")}</div>
                <label className="search-filter-check">
                  <input type="checkbox" checked={onlyMine} onChange={(e) => setOnlyMine(e.target.checked)} />
                  <WhoAvatar who={visitor} size={18} />
                  <span>{whoName(visitor)}</span>
                </label>
                <input
                  className="search-filter-input"
                  placeholder={ui("姓名")}
                  value={ownerQ}
                  onChange={(e) => setOwnerQ(e.target.value)}
                />
              </div>
              <div className="search-filter-group">
                <div className="search-filter-label">{ui("文件夹")}</div>
                <input
                  className="search-filter-input"
                  placeholder={ui("输入文件夹名称")}
                  value={folderQ}
                  onChange={(e) => setFolderQ(e.target.value)}
                />
              </div>
              <div className="search-filter-group">
                <div className="search-filter-label">{ui("最近浏览")}</div>
                {([
                  [1, ui("最近一天")],
                  [7, ui("最近一周")],
                  [30, ui("最近一个月")],
                  [90, ui("最近三个月")],
                ] as const).map(([days, label]) => (
                  <label key={days} className="search-filter-radio">
                    <input
                      type="radio"
                      name="search-range"
                      checked={rangeDays === days}
                      onChange={() => {}}
                      onClick={() => setRangeDays(rangeDays === days ? 0 : days)}
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
            </aside>}
          </div>
        </>
      )}
    </Modal>
  );
}

// ---------- 模板 ----------

export function TemplatesModal({ onPick, onPickCustom, onPickDoc, onClose, docs, parentId = null, phoneImport }: {
  phoneImport?: (accept: string) => void;
  onPick: (t: Template, parentId: string | null) => void;
  onPickCustom?: (id: string, parentId: string | null) => void;
  /** 飞书「转换为模板」的文档：用它新建 */
  onPickDoc?: (docId: string, parentId: string | null) => void;
  onClose: () => void;
  /** 飞书「新建到 我的文档库 ✎」：给了文档树就能改新建位置 */
  docs?: DocMeta[];
  parentId?: string | null;
}) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("推荐");
  const [searching, setSearching] = useState(false);
  const [where, setWhere] = useState<string | null>(parentId);
  const [choosing, setChoosing] = useState(false);
  const whereName = where ? docs?.find((d) => d.id === where)?.title || ui("未命名文档") : ui("我的文档库");
  // 自定义模板（飞书「使用自定义模板」）：文档 ⋯「保存为模板」存进来
  const [mine, setMine] = useState<CustomTemplate[]>([]);
  useEffect(() => {
    api.listTemplates().then(setMine, () => setMine([]));
  }, []);
  const removeMine = async (t: CustomTemplate) => {
    if (!(await confirmDialog({ title: ui("删除模板「{0}」？", t.name), body: ui("已用它创建的文档不受影响。"), ok: ui("删除"), danger: true }))) return;
    await api.removeTemplate(t.id);
    setMine((l) => l.filter((x) => x.id !== t.id));
  };
  // 飞书分类顺序：我的模板、推荐、最新、热门模板、项目管理……其他
  const groups: Record<string, string[]> = { 我的模板: [], 推荐: [], ...Object.fromEntries(TEMPLATE_GROUPS) };
  const q = query.trim().toLowerCase();
  const showMine = !!onPickCustom && (q ? true : category === "我的模板" || category === "推荐");
  const mineShown = showMine ? mine.filter((t) => !q || t.name.toLowerCase().includes(q)) : [];
  const docTpls = showMine && onPickDoc ? (docs ?? []).filter((d) => d.isTemplate && !d.trashedAt && (!q || d.title.toLowerCase().includes(q))) : [];
  const templates = category === "我的模板" && !q ? [] : TEMPLATES.filter((t) => q
    ? (t.name + t.desc).toLowerCase().includes(q)
    : category === "推荐" ? t.id === "blank" || (groups["热门模板"] ?? []).includes(t.id) || (groups["最新"] ?? []).includes(t.id) : groups[category].includes(t.id));
  if (phoneImport) {
    const custom = category === "我的模板";
    const featured = TEMPLATES.filter((t) => t.id !== "blank" && (q ? templates.includes(t)
      : searching || (!custom && ["meeting", "weekly", "prd"].includes(t.id))));
    const blank = TEMPLATES.find((t) => t.id === "blank")!;
    const showCustom = custom || !!q;
    const reset = () => { setSearching(false); setQuery(""); setCategory("推荐"); };
    const close = searching || custom ? reset : onClose;
    return (
      <Modal className="pd-full" onClose={close}>
        <header className="pd-header">
          <button className="pd-circle" title={ui("关闭")} onClick={close}><I.close size={21} /></button>
          <strong>{ui("新建文档")}</strong>
          <button className="pd-circle pd-header-end" title={ui("搜索模板")} onClick={() => { setSearching(!searching); setQuery(""); }}>
            <I.search size={21} />
          </button>
        </header>
        <div className="pd-scroll pd-templates">
          {searching ? <label className="pd-search"><I.search /><input autoFocus type="search" value={query}
            placeholder={ui("搜索模板")} onChange={(e) => setQuery(e.target.value)} /></label> : (
            <button className="pd-button pd-blue" onClick={() => onPick(blank, where)}><I.plus size={20} />{ui("空白文档")}</button>
          )}
          <div className="pd-section-title">
            <h2>{q ? ui("搜索结果") : custom ? ui("自定义模板") : ui("文档模板")}</h2>
            <button className="pd-button" onClick={() => { reset(); if (!custom) setCategory("我的模板"); }}>
              {custom ? ui("文档模板") : ui("自定义模板")}
            </button>
          </div>
          <div className="pd-template-rows">
            {showCustom && docTpls.map((doc) => (
              <button key={doc.id} className="pd-button pd-template" onClick={() => onPickDoc?.(doc.id, where)}>
                <span className="pd-cover" style={coverStyle(doc.cover, doc.coverY, "thumbnail") ?? undefined}>
                  {!doc.cover && <DocIcon doc={doc} size={34} />}
                </span>
                <span><b>{doc.title}</b><small>{relTime(doc.updatedAt)}</small></span>
              </button>
            ))}
            {showCustom && mineShown.map((t) => (
              <div className="pd-template-custom" key={t.id}>
                <button className="pd-button pd-template" onClick={() => onPickCustom?.(t.id, where)}>
                  <span className="pd-cover"><I.template size={32} /></span>
                  <span><b>{t.name}</b><small>{t.preview.join(" · ") || relTime(t.createdAt)}</small></span>
                </button>
                <button className="pd-button" title={ui("删除模板")} onClick={() => void removeMine(t)}><I.trash size={20} /></button>
              </div>
            ))}
            {featured.map((t) => (
              <button key={t.id} className="pd-button pd-template" onClick={() => onPick(t, where)}>
                <span className="pd-cover" style={coverStyle(t.cover, 50, "thumbnail") ?? undefined} />
                <span><b>{t.name}</b><small>{t.desc}</small></span>
                <span aria-hidden="true">↗</span>
              </button>
            ))}
            {!featured.length && !docTpls.length && !mineShown.length && (
              <p className="pd-empty">{q ? ui("没有匹配的模板") : ui("还没有自定义模板，可从文档菜单中选择「保存为模板」。")}</p>
            )}
          </div>
          {!searching && !custom && <div className="pd-rows pd-import">
            <button className="pd-button" onClick={() => phoneImport(".docx")}><I.doc size={21} />{ui("导入 Word 文件")}<I.chevronRight /></button>
            <button className="pd-button" onClick={() => phoneImport(".md,.markdown,.txt")}><I.code size={21} />{ui("导入 Markdown")}<I.chevronRight /></button>
            <button className="pd-button" onClick={() => phoneImport(mapFileTypes)}><I.mindmap size={21} />{ui("导入思维导图")}<I.chevronRight /></button>
          </div>}
        </div>
      </Modal>
    );
  }
  return (
    <Modal className="templates-modal" width={1160} onClose={onClose} title={
      <div className="templates-header">
        {docs ? (
          <button className="tpl-where" title={ui("修改新建位置")} onClick={() => setChoosing(true)}>
            {ui("新建到")} <I.folder /> {whereName} <I.edit size={13} />
          </button>
        ) : (
          <span><I.folder /> {ui("我的文档库")}</span>
        )}
        <label><I.search /><input type="search" placeholder={ui("搜索模板")} value={query} onChange={(e) => setQuery(e.target.value)} /></label>
        <span><I.docBlue /> {ui("文档")}</span>
      </div>
    }>
      <nav aria-label={ui("模板分类")}>
        {Object.keys(groups).map((group) => (
          <button key={group} aria-pressed={!q && category === group} onClick={() => {
            setQuery("");
            setCategory(group);
          }}>{ui(group)}</button>
        ))}
      </nav>
      <section>
        <h2>{q ? ui("搜索结果") : category === "推荐" ? ui("为你推荐") : ui(category)}</h2>
        {!templates.length && !mineShown.length && !docTpls.length && (
          <p className="muted">{category === "我的模板" && !q ? ui("还没有自定义模板：在文档 ⋯ 菜单里「保存为模板」") : ui("没有匹配的模板")}</p>
        )}
        <div className="tpl-grid">
          {docTpls.map((d) => (
            <div key={d.id} className="tpl-card tpl-mine tpl-doc" data-doc={d.id} role="button" tabIndex={0} onClick={() => onPickDoc?.(d.id, where)} onKeyDown={(e) => e.key === "Enter" && onPickDoc?.(d.id, where)}>
              <span className="tpl-name">{d.icon ?? <I.template />} {d.title}</span>
              <span className="tpl-desc">{ui("我的模板 · 由文档转换 · {0}", relTime(d.updatedAt))}</span>
            </div>
          ))}
          {mineShown.map((t) => (
            <div key={t.id} className="tpl-card tpl-mine" role="button" tabIndex={0} onClick={() => onPickCustom?.(t.id, where)} onKeyDown={(e) => e.key === "Enter" && onPickCustom?.(t.id, where)}>
              <span className="tpl-name"><I.template /> {t.name}</span>
              <span className="tpl-preview" aria-hidden="true">{t.preview.map((h, i) => <span key={i}>{h}</span>)}</span>
              <span className="tpl-desc">{ui("我的模板 · {0}", relTime(t.createdAt))}</span>
              <button className="icon-btn small tpl-del" title={ui("删除模板")} onClick={(e) => { e.stopPropagation(); void removeMine(t); }}><I.trash size={13} /></button>
            </div>
          ))}
          {templates.map((t) => (
            <button key={t.id} className="tpl-card" onClick={() => onPick(t, where)} title={t.desc}>
              {t.id === "blank" ? (
                <span className="tpl-blank"><I.plus size={42} /> {ui("新建空白文档")}</span>
              ) : (
                <>
                  <span className="tpl-name">{t.icon} {t.name}</span>
                  <span className="tpl-cover" style={coverStyle(t.cover, 50, "thumbnail") ?? undefined} />
                  <span className="tpl-preview" aria-hidden="true">
                    {t.markdown().split("\n").filter((line) => line.startsWith("## ")).slice(0, 3).map((line) =>
                      <span key={line}>{line.slice(3)}</span>)}
                  </span>
                  <span className="tpl-desc">{t.desc}</span>
                </>
              )}
            </button>
          ))}
        </div>
      </section>
      {choosing && docs && (
        <MoveModal docs={docs} pick={{ title: ui("新建到"), ok: ui("确定"), initial: where }} onMove={setWhere} onClose={() => setChoosing(false)} />
      )}
    </Modal>
  );
}

// ---------- 快捷键 ----------

const SHORTCUTS: [string, [string, string][]][] = [
  [
    ui("常用"),
    [
      [ui("撤销"), `${MOD} Z`],
      [ui("重做"), `${MOD} ⇧ Z`],
      [ui("搜索文档"), `${MOD} K`],
      [ui("高级搜索"), `${MOD} ⇧ F`],
      [ui("查找"), `${MOD} F`],
      [ui("查找和替换"), `${MOD} ⇧ H`],
      [ui("新建文档"), `${MOD} Alt N`],
      [ui("插入内容"), "/"],
      [ui("提及人、日期或文档"), "@"],
      [ui("引用文档"), "[["],
    ],
  ],
  [
    ui("模式切换"),
    [
      [ui("编辑模式"), "Ctrl ⌥ E"],
      [ui("修订模式"), `${MOD} ⌥ X`],
      [ui("阅读模式"), "Ctrl ⌥ V"],
    ],
  ],
  [
    ui("文本格式"),
    [
      [ui("粗体"), `${MOD} B`],
      [ui("斜体"), `${MOD} I`],
      [ui("下划线"), `${MOD} U`],
      [ui("删除线"), `${MOD} ⇧ X`],
      [ui("行内代码"), `${MOD} E`],
      [ui("插入链接"), `${MOD} K`],
      [ui("添加评论"), `${MOD} Alt M`],
    ],
  ],
  [
    ui("块"),
    [
      [ui("正文"), `${MOD} Alt 0`],
      [ui("一 ~ 六级标题"), `${MOD} Alt 1~6`],
      [ui("有序列表"), `${MOD} Alt 7`],
      [ui("无序列表"), `${MOD} Alt 8`],
      [ui("任务"), `${MOD} Alt 9`],
      [ui("代码块"), `${MOD} Alt C`],
      [ui("引用"), `${MOD} ⇧ B`],
      [ui("左 / 中 / 右对齐"), `${MOD} ⇧ L / E / R`],
      [ui("缩进 / 取消缩进"), "Tab / ⇧ Tab"],
    ],
  ],
  [
    ui("思维导图"),
    [
      [ui("编辑主题"), "F2"],
      [ui("添加子主题"), "Tab"],
      [ui("添加同级主题"), "Enter"],
      [ui("插入父主题"), MOD + " Enter"],
      [ui("提升一级"), "⇧ Tab"],
      [ui("编辑时换行"), "⇧ Enter"],
      [ui("展开或收起分支"), "/"],
      [ui("适应画布"), "0"],
    ],
  ],
  [
    "Markdown",
    [
      [ui("标题"), ui("# 空格")],
      [ui("无序列表"), ui("- 空格")],
      [ui("有序列表"), ui("1. 空格")],
      [ui("任务"), ui("[] 空格")],
      [ui("引用"), ui("> 空格")],
      [ui("代码块"), "``` " + ui("空格键")],
      [ui("分割线"), "---"],
      [ui("粗体 / 斜体"), ui("**文字** / *文字*")],
      [ui("行内代码"), ui("`代码`")],
    ],
  ],
];

export function ShortcutsModal({ onClose }: { onClose: () => void }) {
  return (
    <Modal title={ui("快捷键")} onClose={onClose} width={720}>
      <div className="shortcut-grid">
        {SHORTCUTS.map(([group, list]) => (
          <div key={group} className="shortcut-group">
            <div className="shortcut-title">{group}</div>
            {list.map(([name, keys]) => (
              <div key={name} className="shortcut-row">
                <span>{name}</span>
                <span className="keys">
                  {keys.split(" ").map((k, i) => (
                    <kbd key={i}>{k}</kbd>
                  ))}
                </span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </Modal>
  );
}

// ---------- 文档信息 / 字数统计 ----------

export function countWords(editor: Editor | null) {
  const text = editor?.state.doc.textBetween(0, editor.state.doc.content.size, "\n", " ") ?? "";
  const cjk = (text.match(/[㐀-鿿豈-﫿぀-ヿ가-힯]/g) ?? []).length;
  const latinWords = (text.replace(/[㐀-鿿豈-﫿぀-ヿ가-힯]/g, " ").match(/[A-Za-z0-9_'’-]+/g) ?? []).length;
  const chars = text.replace(/\s/g, "").length;
  const charsWithSpace = text.replace(/\n/g, "").length;
  let paragraphs = 0;
  let images = 0;
  let tables = 0;
  editor?.state.doc.descendants((n) => {
    if (n.isTextblock && n.textContent.trim()) paragraphs++;
    if (n.type.name === "image") images++;
    if (n.type.name === "table") tables++;
    return true;
  });
  return { words: cjk + latinWords, cjk, latinWords, chars, charsWithSpace, paragraphs, images, tables };
}

export function DocInfoModal({ doc, editor, commentCount = 0, onClose }: { doc: DocMeta; editor: Editor | null; commentCount?: number; onClose: () => void }) {
  const c = countWords(editor);
  const minutes = Math.max(1, Math.round(c.words / 400));
  const likeCount = doc.likes?.length ?? 0;
  return (
    <Modal title={ui("文档信息")} onClose={onClose} width={440}>
      <div className="info-list">
        <div className="info-row">
          <span>{ui("创建者")}</span>
          <span className="info-user">
            {doc.createdBy ? (
              <>
                <WhoAvatar who={doc.createdBy} size={20} /> <WhoName who={doc.createdBy} />
              </>
            ) : (
              "—"
            )}
          </span>
        </div>
        <div className="info-row">
          <span>{ui("创建时间")}</span>
          <span>{fullTime(doc.createdAt)}</span>
        </div>
        <div className="info-row">
          <span>{ui("最近修改")}</span>
          <span>
            {fullTime(doc.updatedAt)}
            {doc.updatedBy ? (
              <>
                {" · "}
                <WhoName who={doc.updatedBy} />
              </>
            ) : null}
          </span>
        </div>
        <DocInfoPeople doc={doc} />
        <div className="info-sep" />
        <div className="info-section-title">{ui("文档统计")}</div>
        <div className="info-stats">
          <div>
            <b>{c.words.toLocaleString(uiLocale)}</b>
            <span>{ui("字数")}</span>
          </div>
          <div>
            <b>{c.chars.toLocaleString(uiLocale)}</b>
            <span>{ui("字符数（不计空格）")}</span>
          </div>
          <div>
            <b>{c.charsWithSpace.toLocaleString(uiLocale)}</b>
            <span>{ui("字符数（计空格）")}</span>
          </div>
          <div>
            <b>{c.paragraphs}</b>
            <span>{ui("段落")}</span>
          </div>
          <div>
            <b>{c.images}</b>
            <span>{ui("图片")}</span>
          </div>
          <div>
            <b>{ui("约 {0} 分钟", minutes)}</b>
            <span>{ui("阅读时长")}</span>
          </div>
        </div>
        <p className="info-note">{ui("字数 = 中日韩文字数 + 英文单词数（{0} + {1}）", c.cjk, c.latinWords)}</p>
        <div className="info-sep" />
        <div className="info-section-title">{ui("互动统计")}</div>
        <div className="info-stats info-stats-2">
          <div>
            <b>{likeCount.toLocaleString(uiLocale)}</b>
            <span>{ui("点赞总数")}</span>
          </div>
          <div>
            <b>{commentCount.toLocaleString(uiLocale)}</b>
            <span>{ui("评论总数")}</span>
          </div>
        </div>
      </div>
    </Modal>
  );
}

// ---------- 移动到 ----------

export function MoveModal({
  doc,
  docs,
  onMove,
  onClose,
  shortcut = false,
  pick,
  excludeIds,
}: {
  doc?: DocMeta;
  docs: DocMeta[];
  onMove: (parentId: string | null) => void;
  onClose: () => void;
  /** 「添加快捷方式到」：选的是放快捷方式的位置，文档自身不动 */
  shortcut?: boolean;
  /** 只选一个位置（模板库「新建到」）：标题、按钮文字和初始位置 */
  pick?: { title: string; ok: string; initial: string | null };
  /** 批量移动时禁止移入选中节点或其子孙 */
  excludeIds?: Set<string>;
}) {
  const [target, setTarget] = useState<string | null>(pick ? pick.initial : doc?.parentId ?? null);
  // 不能移到自己或自己的子孙下
  const banned = useMemo(() => {
    const s = new Set<string>(doc ? [doc.id] : []);
    if (excludeIds) for (const id of excludeIds) s.add(id);
    let grew = true;
    while (grew) {
      grew = false;
      for (const d of docs) if (d.parentId && s.has(d.parentId) && !s.has(d.id)) (s.add(d.id), (grew = true));
    }
    return s;
  }, [doc?.id, docs, excludeIds]);
  const tree = useMemo(() => buildTree(docs.filter((d) => !d.shortcutOf && (shortcut || !banned.has(d.id)))), [docs, banned, shortcut]);
  const row = (n: TreeNode, depth: number): React.ReactNode => (
    <React.Fragment key={n.id}>
      <div className={`move-row ${target === n.id ? "active" : ""}`} style={{ paddingLeft: 12 + depth * 18 }} onClick={() => setTarget(n.id)}>
        <DocIcon doc={n} /> <span>{n.title || ui("未命名文档")}</span>
      </div>
      {n.kids.map((k) => row(k, depth + 1))}
    </React.Fragment>
  );
  return (
    <Modal
      title={pick ? pick.title : shortcut ? ui("为「{0}」添加快捷方式到", doc?.title || ui("未命名文档")) : ui("移动「{0}」到", doc?.title || ui("未命名文档"))}
      onClose={onClose}
      width={460}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {ui("取消")}
          </button>
          <button
            className="btn primary"
            onClick={() => {
              onMove(target);
              onClose();
            }}
          >
            {pick ? pick.ok : shortcut ? ui("添加到此处") : ui("移动到此处")}
          </button>
        </>
      }
    >
      <div className="move-list">
        <div className={`move-row ${target === null ? "active" : ""}`} onClick={() => setTarget(null)}>
          <I.home /> <span>{pick ? ui("我的文档库") : ui("文档库（根目录）")}</span>
        </div>
        {tree.map((n) => row(n, 1))}
      </div>
    </Modal>
  );
}
