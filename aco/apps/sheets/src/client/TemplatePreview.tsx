import { ui } from "./i18n";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createCondStyleLookup } from "../shared/condition.js";
import { WorkbookPreview, usePreviewValues } from "./WorkbookPreview";
import { request } from "./api";
import { ChartView } from "./Chart";
import { useTemplateList, type PersonalTemplate } from "./templateLibrary";
import { TemplateSettings } from "./TemplateSettings";
import { I } from "./icons";
import { SheetLayout, chartFilteredRows } from "./layout";
import { useSheetLayout } from "./theme";
import { paintOutput } from "./render";
import type { Sheet } from "./types";

export type Template = { id: string; title: string; description: string; color: string; preview?: Sheet[] };

// 缩略图取实际模板的代表列，沿用单元格绘制器的标签、复选框和数字格式。
export function Thumbnail({ id, sheets }: { id?: string; sheets: Sheet[] }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const sheet = sheets.find((s) => !s.hidden) ?? sheets[0];
  const chart = sheet.charts[0];
  const source = (chart?.sourceSheet && sheets.find((s) => s.id === chart.sourceSheet)) || sheet;
  const { values, reader } = usePreviewValues(sheets, source);
  const hidden = useMemo(() => chart ? chartFilteredRows(source, values, reader) : undefined, [chart, source, values, reader]);
  useLayoutEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext("2d");
    if (!el || !ctx || chart) return;
    const roster = id === "roster";
    const b = { c0: id === "budget" ? 1 : 0, c1: roster ? 6 : 3, r0: 0, r1: roster ? 3 : 6 };
    const thumb = !id ? sheet : {
      ...sheet,
      hiddenCols: roster ? [0, 4, 5] : id === "project" ? [1] : [],
      colWidths: roster ? { ...sheet.colWidths, 1: 66, 3: 96 } : { ...sheet.colWidths, 0: 102 },
    };
    const layout = new SheetLayout(thumb, values, null);
    const { w, h } = layout.rangeRect(b);
    el.width = Math.min(w, 1024) * 2;
    el.height = Math.min(h, 512) * 2;
    ctx.scale(2, 2);
    paintOutput(ctx, layout, b, createCondStyleLookup(thumb, values), new Map());
  }, [id, sheet, values, chart]);
  return chart ? (
    <div className="template-chart" style={{ aspectRatio: `${chart.w} / ${chart.h}` }}>
      <ChartView chart={chart} sheet={source} values={values} hidden={hidden} paper />
    </div>
  ) : <canvas ref={canvas} />;
}

type Actions = {
  creating: boolean;
  create: (id: string, templateVersion?: number) => void;
};

export function TemplateCard({ template: t, creating, create, preview }: Actions & {
  template: Template; preview: (id: string) => void;
}) {
  return (
    <div className="template-card" style={{ "--tc": t.color } as React.CSSProperties}>
      <button className="template-direct" disabled={creating} aria-label={t.title} onClick={() => create(t.id)} title={t.description}>
        <div className="template-thumb" aria-hidden="true">
          {t.preview?.length ? <Thumbnail id={t.id} sheets={t.preview} /> : <I.template size={28} />}
          {!!t.preview?.length && <span className="template-use">{ui("使用")}</span>}
        </div>
        <div className="template-name">{t.title}</div>
        <div className="template-desc">{t.description}</div>
      </button>
      {!!t.preview?.length && (
        <button className="template-open" disabled={creating} aria-label={ui("预览{0}", t.title)} onClick={(event) => {
          // WebKit does not focus clicked buttons. Give the native dialog a return target.
          event.currentTarget.focus({ preventScroll: true });
          preview(t.id);
        }}>
          <I.eye size={14} /><span>{ui("预览")}</span>
        </button>
      )}
    </div>
  );
}

type LibraryEntry = Template | PersonalTemplate;

function TemplateDetail({ item, create, creating, refresh }: Actions & { item: LibraryEntry; refresh: (id: string) => void }) {
  const personal = "version" in item ? item : null;
  const [sheets, setSheets] = useState<Sheet[] | undefined>("preview" in item ? item.preview : undefined);
  const [error, setError] = useState("");
  const [mode, setMode] = useState<"edit" | "remove" | null>(null);
  useEffect(() => {
    if (!personal) return;
    const controller = new AbortController();
    const { signal } = controller;
    request<PersonalTemplate & { preview: Sheet[] }>(`api/templates/mine/${personal.id}`, { signal, cache: "no-store" }).then(
      (result) => {
        if (signal.aborted) return;
        if (!Array.isArray(result.preview) || !result.preview.length || result.id !== personal.id) setError(ui("无法预览模板，请刷新列表后重试"));
        else if (personal.version !== result.version) setError(ui("模板已被修改，请刷新后查看"));
        else setSheets(result.preview);
      },
      (reason) => { if (!signal.aborted) setError(reason.message || ui("无法预览模板")); },
    );
    return () => controller.abort();
  }, [personal]);

  if (personal && mode) {
    return <TemplateSettings item={personal} remove={mode === "remove"} cancel={() => setMode(null)} refresh={refresh} />;
  }
  return (
    <>
      <div className="template-info">
        <div>
          <strong title={item.title}>{item.title}</strong>
          <p title={item.description}>{item.description || ui("{0} 个工作表", personal?.sheetNames.length ?? 1)}</p>
        </div>
        <div className="template-buttons">
          {personal && (
            <>
              <button className="icon-btn" disabled={creating} aria-label={ui("编辑模板信息")} title={ui("编辑模板信息")} onClick={() => setMode("edit")}><I.edit /></button>
              <button className="icon-btn" disabled={creating} aria-label={ui("删除模板")} title={ui("删除模板")} onClick={() => setMode("remove")}><I.trash /></button>
            </>
          )}
          <button className="btn primary" disabled={creating || !sheets?.length} onClick={() => create(item.id, personal?.version)}>
            {creating ? ui("正在创建…") : ui("使用此模板")}
          </button>
        </div>
      </div>
      {error ? (
        <div className="template-none" role="alert">
          {error}<button className="btn" onClick={() => refresh(item.id)}>{ui("刷新列表")}</button>
        </div>
      ) : sheets?.length ? (
        <WorkbookPreview sheets={sheets} />
      ) : <div className="template-none" role="status">{ui("正在加载模板…")}</div>}
    </>
  );
}

export function TemplatePreview({ initial, templates, personal, creating, create, error, clearError, onClose }: Actions & {
  initial: string; templates: Template[]; personal: boolean; error: { id: string; message: string; stale: boolean } | null;
  clearError: () => void; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const [active, setActive] = useState(initial);
  const [search, setSearch] = useState("");
  const [privateTab, setPrivateTab] = useState(initial === "mine");
  const mine = personal && privateTab;
  const phone = useSheetLayout() === "phone";
  const browsing = !phone || mine;
  const library = useTemplateList(mine);
  const query = search.trim().toLowerCase();
  const all: LibraryEntry[] = mine ? library.items ?? [] : templates.filter((t) => t.preview?.length);
  const results = all.filter((item) => {
    const names = "sheetNames" in item ? item.sheetNames : item.preview!.map((s) => s.name);
    return !query || [item.title, item.description, ...names].some((s) => s.toLowerCase().includes(query));
  });
  const current = results.find((t) => t.id === active) ?? results[0];
  const stale = mine && error?.stale && error.id === current?.id;
  const refresh = (id: string) => {
    clearError();
    setSearch("");
    setActive(id);
    library.reload();
  };
  useLayoutEffect(() => {
    const pane = dialog.current!;
    // 在触屏设备上避免弹出软键盘遮住预览。
    close.current!.autofocus = true;
    pane.showModal();
    return () => pane.close();
  }, []);
  useEffect(() => {
    dialog.current?.querySelector(".template-list [aria-pressed=true]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [current?.id, query]);

  return (
    <dialog className="template-window" ref={dialog} aria-label={ui("模板预览")} onCancel={(e) => { e.preventDefault(); onClose(); }}
      onMouseDown={(e) => {
        const box = e.currentTarget.getBoundingClientRect();
        if (e.target === e.currentTarget && (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom)) onClose();
      }}>
      <header>
        <strong>{phone ? mine ? ui("个人模板") : ui("模板预览") : ui("模板中心")}</strong>
        {personal && !phone && (
          <div className="seg template-mode" role="group" aria-label={ui("模板来源")}>
            {[ui("内置模板"), ui("我的模板")].map((label, i) => (
              <button key={label} aria-pressed={mine === !!i} className={mine === !!i ? "on" : ""} disabled={creating}
                onClick={() => { setPrivateTab(!!i); setSearch(""); clearError(); }}>{label}</button>
            ))}
          </div>
        )}
        {browsing && <div className="search-box">
          <I.search size={14} />
          <input aria-label={ui("搜索模板")} value={search} onChange={(e) => setSearch(e.target.value)} placeholder={ui("搜索模板")} />
          {search && <button className="icon-btn mini" aria-label={ui("清空模板搜索")} onClick={() => setSearch("")}><I.close size={12} /></button>}
        </div>}
        <button className={phone ? "ph-circle" : "icon-btn"} ref={close} aria-label={ui("关闭模板预览")} onClick={onClose}>
          {phone ? <I.chevronLeft size={21} /> : <I.close />}
        </button>
      </header>
      {!stale && error && current?.id === error.id && <div className="template-error" role="alert">{error.message}</div>}
      {current ? (
        <div className="template-content">
          {browsing && <div className="template-list" role="group" aria-label={ui("模板列表")}>
            {results.map((t) => (
              <button aria-pressed={current === t} key={t.id} disabled={creating} onClick={() => setActive(t.id)} title={t.title}>
                <span style={{ color: "color" in t ? t.color : "var(--success)" }}><I.template size={17} /></span>
                <span className="template-item-title">{t.title}</span>
              </button>
            ))}
          </div>}
          <section>
            {stale ? <div className="template-none" role="alert">
              {error.message}<button className="btn primary" onClick={() => refresh(current.id)}>{ui("刷新列表")}</button>
            </div> : <TemplateDetail key={current.id} item={current} create={create} creating={creating} refresh={refresh} />}
          </section>
        </div>
      ) : mine && library.error ? (
        <div className="template-none" role="alert">
          {library.error}<button className="btn" onClick={library.reload}>{ui("重试")}</button>
        </div>
      ) : mine && !library.items ? (
        <div className="template-none" role="status">{ui("正在加载模板…")}</div>
      ) : mine && !library.items?.length ? (
        <div className="template-none" role="status">
          <I.template size={32} /><strong>{ui("还没有个人模板")}</strong>
          <span>{ui("打开表格，在右上角的「更多」中选择「保存为我的模板」。")}</span>
          <button className="btn" onClick={library.reload}>{ui("刷新列表")}</button>
        </div>
      ) : (
        <div className="template-none" role="status">
          <I.search size={30} /><span>{ui("没有找到相关模板")}</span>
          <button className="btn" onClick={() => setSearch("")}>{ui("查看全部模板")}</button>
        </div>
      )}
    </dialog>
  );
}
