import { ui } from "./i18n.js";
import { useEffect, useRef, useState, type ComponentProps } from "react";
import type { HocuspocusProvider } from "@hocuspocus/provider";
import type { DocMeta } from "./api.js";
import { DocByline } from "./agents.js";
import { cachedBody } from "./cache.js";
import { coverStyle } from "./data.js";
import type { DocPage } from "./DocPage.js";
import { I } from "./icons.js";

const loadEditor = () => import("./editor.js");
const loadConnection = () => import("./liveDoc.js");

export function prepareEditor() {
  void Promise.all([loadConnection(), loadEditor()]).catch(() => {});
}

export function prepareConnection() {
  void loadConnection().then(({ prepareSocket }) => prepareSocket()).catch(() => {});
}

// Wait for the editor's permission controls and watermark on restricted documents.
// Parent permissions also apply to descendants without their own settings.
function needsControls(doc: DocMeta, docs: DocMeta[]) {
  if (doc.classification === "confidential" || doc.classification === "secret") return true;
  const seen = new Set<string>();
  let current: DocMeta | undefined = doc;
  while (current) {
    if (current.perms?.copy === "owner" || current.perms?.export === "owner") return true;
    const parentId: string | null = current.parentId;
    if (!parentId) return false;
    if (seen.has(parentId)) return true;
    seen.add(parentId);
    current = docs.find((item) => item.id === parentId);
  }
  return true;
}

export function DocPreview({ id, synced, doc, title, status, retry, home, expandSidebar }: {
  id?: string;
  synced?: HocuspocusProvider;
  doc?: DocMeta;
  title: string;
  status: string;
  retry?: () => void;
  home: () => void;
  expandSidebar?: () => void;
}) {
  const body = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!body.current || !id) return;
    const element = body.current;
    let live = true;
    async function preview() {
      if (synced) {
        const { openingBlocks } = await loadConnection();
        if (!live) return;
        for (const { tag, text } of openingBlocks(synced.document)) {
          const block = document.createElement(tag);
          block.textContent = text;
          element.append(block);
        }
      } else if (id) {
        const snapshot = await cachedBody(id);
        if (!live || !snapshot) return;
        const editor = await loadEditor();
        if (live) element.replaceChildren(editor.previewContent(snapshot));
      }
    }
    void preview().catch((error) => console.warn("Unable to preview document", error));
    return () => { live = false; element.replaceChildren(); };
  }, [id, synced]);

  const cover = coverStyle(doc?.cover, doc?.coverY);
  return (
    <div className={doc?.fontSize === "small" ? "doc-page small-text" : "doc-page"}>
      <header className="doc-topbar">
        <button className="icon-btn back-home" title={ui("返回主页")} onClick={home}><I.chevronLeft size={18} /></button>
        {expandSidebar && <button className="icon-btn" title={ui("展开侧边栏")} onClick={expandSidebar}><I.sidebar /></button>}
        <nav className="crumbs">
          <div className="crumb-current"><span className="crumb-title">{title}</span></div>
          <div className="crumb-path"><span className="save-state" role="status">{status}</span></div>
        </nav>
        {retry && <button className="btn" onClick={retry}>{ui("重试")}</button>}
      </header>
      <div className="doc-scroll">
        {cover && <div className="doc-cover" style={cover} />}
        <div className={`doc-canvas ${doc?.width ?? ""} ${cover ? "has-cover" : ""}`}>
          <div className="doc-body">
            <div className={doc?.icon ? "doc-head has-icon" : "doc-head"}>
              {doc?.icon && <span className="doc-big-icon">{doc.icon}</span>}
              {(!doc?.icon || !cover) && <div className="doc-head-actions"><span /></div>}
              <h1 className="doc-title">{title}</h1>
              {doc && !doc.hideInfo && <div className="doc-meta"><DocByline doc={doc} /></div>}
            </div>
            <article className="ProseMirror" ref={body} />
          </div>
        </div>
      </div>
    </div>
  );
}

export function DocSession({ confirmed, previewStatus, retry, ...props }:
  Omit<ComponentProps<typeof DocPage>, "provider" | "reading" | "setReading"> & {
    confirmed: boolean;
    previewStatus: string;
    retry?: () => void;
  }
) {
  const id = props.doc.id;
  const [reading, setReading] = useState(false);
  const [ready, setReady] = useState<HocuspocusProvider | null>(null);
  const [editor, setEditor] = useState<typeof import("./editor.js") | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!confirmed || failed) return;
    let live = true;
    let disconnect: (() => void) | undefined;
    const fail = () => { if (live) setFailed(true); };
    void loadConnection().then(({ connectDoc }) => {
      if (live) disconnect = connectDoc(id, setReady);
    }).catch(fail);
    void loadEditor().then((module) => { if (live) setEditor(module); }, fail);
    return () => {
      live = false;
      disconnect?.();
      setReady(null);
    };
  }, [id, confirmed, failed]);
  if (confirmed && ready && editor) {
    return <editor.DocPage {...props} provider={ready} reading={reading} setReading={setReading} />;
  }
  const synced = confirmed && ready ? ready : undefined;
  return (
    <DocPreview
      id={needsControls(props.doc, props.docs) ? undefined : id}
      synced={synced}
      doc={props.doc}
      title={props.doc.title}
      home={props.actions.home}
      status={failed ? ui("编辑器加载失败") : synced ? ui("只读预览 · 正在加载编辑器") : previewStatus}
      retry={failed ? () => setFailed(false) : retry}
      expandSidebar={props.sidebarCollapsed ? props.onExpandSidebar : undefined}
    />
  );
}
