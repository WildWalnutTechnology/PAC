import { appVisitorLabel } from "@t3tools/pac-app-sdk/locale";
import { ui, uiLocale } from "./i18n";
import { readWorkbookLink, type WorkbookPosition } from "./workbookLinks";
// 首页：最近 / 收藏 / 回收站，新建空白表格、从模板新建、导入表格文件。

import { useEffect, useReducer, useState } from "react";
import { download, HttpError, request, subscribe } from "./api";
import { duringPageVisit } from "./pageActivity";
import { importDocument, importFile } from "./ImportFile";
import { workbookCreator } from "./creation";
import { duplicateWorkbook, saveAsTemplate } from "./CopyDialog";
import { allows } from "../shared/permissions.js";
import { workbookTag } from "../shared/model.js";
import { loadMe, getVisitor } from "./Mention";
import { I, SheetLogo } from "./icons";
import { TemplateCard, TemplatePreview, type Template } from "./TemplatePreview";
import { PhoneHome, PhoneWorkbookMenu } from "./PhoneHome";
import { useCompactControls } from "./theme";
import type { Summary } from "./types";
import { Menu, Popover, confirmDialog, relativeTime, toast, type MenuItem } from "./ui";

export type PhoneLocation = {
  view: "recent" | "starred";
  query: string;
  list: Summary[];
  scrollTop: number;
};

export function Home({ onOpen, phone, saved, remember }: {
  saved?: PhoneLocation;
  remember: (location?: PhoneLocation) => void;
  onOpen: (id: string, beforeOpen?: undefined, position?: WorkbookPosition) => void;
  phone: boolean;
}) {
  const compact = useCompactControls();
  const [draggingFile, setDraggingFile] = useState(false);
  const [view, setView] = useState<"recent" | "starred" | "trash">(saved?.view ?? "recent");
  const [list, setList] = useState<Summary[] | null>(saved?.list ?? null);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [templateLoad, retryTemplates] = useReducer((v: number) => v + 1, 0);
  const [templateLoaded, setTemplateLoaded] = useState(false);
  const [templateFailed, setTemplateFailed] = useState(false);
  const firstTemplate = templates.find((t) => t.preview?.length);
  const [preview, setPreview] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<{ id: string; message: string; stale: boolean } | null>(null);
  const [newWorkbook] = useState(workbookCreator);
  const [q, setQ] = useState(saved?.query ?? "");
  const link = readWorkbookLink(q);
  const openLink = link && (
    <button className={phone ? "ph-action" : "btn primary"} onClick={() => onOpen(link.target, undefined, link.position)}>
      <I.link size={18} /> {ui("在当前云电脑上打开表格")}
    </button>
  );
  const [menu, setMenu] = useState<{ id: string; el: HTMLElement } | null>(null);
  const [newMenu, setNewMenu] = useState<HTMLElement | null>(null);

  const [refresh, reload] = useReducer((v: number) => v + 1, 0);
  const [failed, setFailed] = useState(false);
  const [creating, setCreating] = useState(false);
  const [visitor, setVisitor] = useState(getVisitor);
  const current = menu && list?.find((s) => s.id === menu.id);

  useEffect(() => {
    remember();
    document.title = "PAC Sheets";
    const stopVisitor = duringPageVisit(() => { void loadMe(true).then(() => setVisitor(getVisitor())); });
    // 首次请求到建立事件连接之间、或断线期间新增的文件没有补发事件。
    const stopList = subscribe(null, { list: reload }, (connected) => { if (connected) reload(); });
    return () => { stopVisitor(); stopList(); };
  }, []);

  useEffect(() => duringPageVisit(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setTemplateFailed(false);
    setTemplateLoaded(false);
    request<{ templates: Template[] }>(`api/templates?locale=${uiLocale}${phone ? "&layout=phone" : ""}`, { signal }).then((r) => {
      if (signal.aborted) return;
      if (Array.isArray(r?.templates)) { setTemplates(r.templates); setTemplateLoaded(true); }
      else setTemplateFailed(true);
    }, () => { if (!signal.aborted) setTemplateFailed(true); });
    return () => controller.abort();
  }), [templateLoad, phone]);

  useEffect(() => duringPageVisit(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setFailed(false);
    if (readWorkbookLink(q)) return;
    request<{ workbooks: Summary[] }>(`api/workbooks?view=${view}&q=${encodeURIComponent(q)}${phone ? "&size=1" : ""}`, { signal }).then(
      (r) => {
        if (signal.aborted) return;
        if (Array.isArray(r.workbooks)) setList(r.workbooks);
        else setFailed(true);
      },
      () => { if (!signal.aborted) setFailed(true); },
    );
    return () => controller.abort();
  }), [view, q, refresh, phone]);

  const search = (value: string) => {
    if (value === q) return;
    setMenu(null);
    setFailed(false);
    setQ(value);
    setList(null);
  };
  const create = async (template?: string, templateVersion?: number) => {
    if (creating) return;
    setCreating(true);
    setPreviewError(null);
    try {
      const layout = phone && template && !templateVersion ? "phone" : undefined;
      const doc = await newWorkbook("api/workbooks", { json: { template, templateVersion, layout, locale: uiLocale } });
      onOpen(doc.id);
    } catch (e) {
      const message = e instanceof Error ? e.message : ui("新建表格失败");
      const stale = e instanceof HttpError && (e.status === 404 || e.status === 409);
      if (preview && template) setPreviewError({ id: template, message, stale });
      else toast(message, "error");
    } finally {
      setCreating(false);
    }
  };

  const more = (s: Summary): MenuItem[] => {
    const path = `api/workbooks/${s.id}`;
    let version = s.version;
    const mutate = async (suffix: string, method: string, json?: object) => {
      try {
        const headers = method === "PATCH" ? undefined : { "If-Match": workbookTag(s.id, version) };
        const result = await request(path + suffix, { method, json, headers });
        if (Number.isSafeInteger(result.version)) version = result.version;
        reload();
        return true;
      } catch (error) {
        if (error instanceof HttpError && error.status === 412) reload();
        toast(error instanceof Error ? error.message : ui("操作失败，请重试"), "error");
        return false;
      }
    };
    const restore = async () => {
      if (await mutate("/restore", "POST")) toast(ui("已恢复"));
    };
    if (view === "trash") return [
      { label: ui("恢复"), icon: <I.history />, onClick: restore },
      "-",
      {
        label: ui("彻底删除"),
        icon: <I.trash />,
        danger: true,
        onClick: async () => {
          if (await confirmDialog({ title: ui("彻底删除"), message: ui("「{0}」将被永久删除，无法恢复。", s.title), okText: ui("彻底删除"), danger: true })) {
            await mutate("?purge=1", "DELETE");
          }
        },
      },
    ];
    const noExport = !allows(s, visitor, "export");
    return [
      { label: ui("在新窗口打开"), icon: <I.share />, onClick: () => window.open(`?target=${s.id}${phone ? "&pac_layout=phone" : ""}`, "_blank") },
      {
        label: s.starred ? ui("取消收藏") : ui("收藏"),
        icon: <I.star />,
        onClick: () => mutate("", "PATCH", { starred: !s.starred }),
      },
      {
        label: ui("创建副本"),
        icon: <I.copy />,
        disabled: noExport,
        onClick: () => duplicateWorkbook(s),
      },
      ...(visitor?.kind === "user" ? [{
        label: ui("保存为我的模板"),
        icon: <I.template />,
        disabled: noExport,
        onClick: () => saveAsTemplate(s),
      }] : []),
      {
        label: ui("下载为 Excel"),
        icon: <I.download />,
        disabled: noExport,
        onClick: () => download(path + "/export?format=xlsx"),
      },
      "-",
      {
        label: ui("删除"),
        icon: <I.trash />,
        danger: true,
        onClick: async () => {
          if (compact && !await confirmDialog({ title: ui("移到回收站"), message: ui("要将「{0}」移到回收站吗？", s.title), okText: ui("移到回收站"), danger: true })) return;
          if (await mutate("", "DELETE")) toast(ui("已移到回收站"), "ok", { label: ui("撤销"), run: restore });
        },
      },
    ];
  };

  return (
    <div className="home" onDragOver={(e) => {
      if (!e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
      const blocked = creating || !!document.querySelector(".dialog-mask, dialog[open]");
      e.dataTransfer.dropEffect = blocked ? "none" : "copy";
      setDraggingFile(!blocked);
    }} onDragLeave={(e) => {
      if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setDraggingFile(false);
    }} onDrop={(e) => {
      if (!e.dataTransfer.files.length) return;
      e.preventDefault();
      setDraggingFile(false);
      if (creating || document.querySelector(".dialog-mask, dialog[open]")) return;
      if (e.dataTransfer.files.length !== 1) return toast(ui("请一次拖入一个表格文件"), "info");
      importDocument(e.dataTransfer.files[0], onOpen);
    }}>
      {draggingFile && <div className="home-file-drop"><I.upload size={26} />{ui("松开以导入表格")}</div>}
      {phone ? (
        <PhoneHome view={view} select={(next) => {
          if (view === next) return;
          setMenu(null);
          setList(null);
          setFailed(false);
          setView(next);
        }} list={list} openLink={openLink} query={q} search={search} initialScroll={saved?.scrollTop}
          onOpen={(id, scrollTop) => {
            if (view !== "trash" && list) remember({ view, query: q, list, scrollTop });
            onOpen(id);
          }} failed={failed} reload={reload}
          more={(id, el) => setMenu({ id, el })} templates={templates} templateFailed={templateFailed} templateLoaded={templateLoaded}
          retryTemplates={retryTemplates} personal={visitor?.kind === "user"} preview={setPreview}
          creating={creating} create={create} upload={() => importFile(onOpen)} />
      ) : <>
      <aside className="home-nav">
        <div className="home-brand">
          <SheetLogo size={28} />
          <span>PAC Sheets</span>
        </div>
        <button className="btn primary block new-btn" disabled={creating} aria-expanded={!!newMenu} onClick={(e) => setNewMenu(newMenu ? null : e.currentTarget)}>
          <I.plus size={14} /> {ui("新建")}
        </button>
        {(
          [
            ["recent", ui("最近访问"), <I.clock key="c" />],
            ["starred", ui("收藏"), <I.star key="s" />],
            ["trash", ui("回收站"), <I.trash key="t" />],
          ] as const
        ).map(([v, label, icon]) => (
          <button key={v} className={`nav-item${view === v ? " on" : ""}`} aria-current={view === v ? "page" : undefined}
            onClick={() => {
              if (view === v) return;
              setMenu(null);
              setList(null);
              setView(v);
            }}>
            {icon}
            {label}
          </button>
        ))}
      </aside>
      <main className="home-main">
        <div className="home-head">
          <h1>{view === "recent" ? ui("最近访问") : view === "starred" ? ui("收藏") : ui("回收站")}</h1>
          {firstTemplate ? (
            <button className="btn template-launch" aria-label={ui("模板中心")} title={ui("模板中心")} disabled={creating}
              onClick={(event) => {
                event.currentTarget.focus({ preventScroll: true });
                setPreview(firstTemplate.id);
              }}>
              <I.template /><span>{ui("模板中心")}</span>
            </button>
          ) : templateFailed && (
            <button className="btn template-launch" onClick={retryTemplates} title={ui("未能加载模板")}>{ui("重试加载模板")}</button>
          )}
          <div className="search-box home-search">
            <I.search size={14} />
            <input aria-label={ui("搜索表格")} placeholder={ui("搜索表格")} value={q} onChange={(e) => search(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Escape" && !e.nativeEvent.isComposing) search(""); }} />
            {q && <button className="icon-btn mini" aria-label={ui("清空搜索")} onClick={() => search("")}><I.close size={12} /></button>}
          </div>
        </div>
        {view === "recent" && !q && (
          <div className="template-row">
            <button className="template-card blank" disabled={creating} aria-label={ui("新建空白表格")} onClick={() => create()}>
              <div className="template-thumb">
                <I.plus size={28} />
              </div>
              <div className="template-name">{ui("新建空白表格")}</div>
              <div className="template-desc">{ui("从空白工作表开始")}</div>
            </button>
            {templates.map((t) => (
              <TemplateCard key={t.id} template={t} creating={creating} create={create} preview={setPreview} />
            ))}
            <button className="template-card" disabled={creating} title={ui("导入 Excel、ODS、Numbers、CSV、TSV 或 TXT 文件")} aria-label={ui("导入表格文件")} onClick={() => importFile(onOpen)}>
              <div className="template-thumb import">
                <I.upload size={26} />
              </div>
              <div className="template-name">{ui("导入表格文件")}</div>
              <div className="template-desc">{ui("Excel、CSV、ODS 等")}</div>
            </button>
          </div>
        )}
        {openLink || <div className="file-table">
          <div className="file-row head">
            <span>{ui("名称")}</span>
            <span>{view === "trash" ? ui("删除时间") : ui("最近修改")}</span>
            <span>{ui("修改人")}</span>
            <span />
          </div>
          {failed && <div className="empty-hint" role="alert">{ui("列表加载失败")}　<button className="btn mini" onClick={reload}>{ui("重试")}</button></div>}
          {!failed && list === null && <div className="empty-hint" role="status">{ui("加载中…")}</div>}
          {!failed && list?.length === 0 && <div className="empty-hint">{q ? ui("没有找到匹配的表格") : view === "trash" ? ui("回收站是空的") : view === "starred" ? ui("还没有收藏的表格") : ui("还没有表格，点「新建」开始")}</div>}
          {list?.map((s) => (
            <div key={s.id} className="file-row" onClick={() => view !== "trash" && onOpen(s.id)}>
              <button className="file-name" disabled={view === "trash"} title={s.title}>
                <SheetLogo size={20} />
                <b>{s.title}</b>
                {s.starred && <I.starFill size={14} />}
              </button>
              <span className="muted">{relativeTime(view === "trash" ? s.deletedAt : s.updatedAt)}</span>
              <span className="muted">{s.updatedBy ? appVisitorLabel(ui, s.updatedBy) : "—"}</span>
              <span>
                <button
                  className="icon-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    setMenu({ id: s.id, el: e.currentTarget });
                  }}
                  aria-label={ui("更多")}
                >
                  <I.more />
                </button>
              </span>
            </div>
          ))}
        </div>}
      </main>
      </>}
      {menu && current && (phone ? (
        <PhoneWorkbookMenu file={current} items={more(current)} close={() => setMenu(null)} />
      ) : (
        <Popover anchor={menu.el} placement="bottom-end" onClose={() => setMenu(null)}>
          <Menu items={more(current)} onClose={() => setMenu(null)} width={160} />
        </Popover>
      ))}
      {newMenu && (
        <Popover anchor={newMenu} onClose={() => setNewMenu(null)}>
          <Menu
            onClose={() => setNewMenu(null)}
            width={200}
            items={[
              { label: ui("空白表格"), icon: <I.plus />, onClick: () => create() },
              ...(firstTemplate ? [{ label: ui("模板中心"), icon: <I.template />, onClick: () => setPreview(firstTemplate.id) }] : []),
              ...templates.map((t) => ({ label: t.title, icon: <I.template />, onClick: () => create(t.id) })),
              "-",
              { label: ui("导入表格文件"), icon: <I.upload />, onClick: () => importFile(onOpen) },
            ]}
          />
        </Popover>
      )}
      {preview && <TemplatePreview initial={preview} templates={templates} personal={visitor?.kind === "user"} creating={creating} create={create}
        error={previewError} clearError={() => setPreviewError(null)} onClose={() => { setPreview(null); setPreviewError(null); }} />}
    </div>
  );
}
