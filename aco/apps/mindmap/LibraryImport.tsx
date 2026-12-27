import { ui } from "./i18n.js";
import React, { useEffect, useRef, useState } from "react";
import { Tool } from "./Controls.js";
import { fileError, ImportPreview, readMapFile, type ImportFile } from "./Exchange.js";
import { I } from "./icons.js";
import type { Topic } from "./model.js";
import { Dialog } from "./ui.js";
import "./mindmap.css";

export { mapFileTypes, outlineFileTypes } from "./Exchange.js";

// Library import deliberately creates nothing until preview is confirmed.
// Parsing is local, and the host creates one normal document or board.
export function LibraryImport({ source, close, create }: {
  source: File; close: () => void; create: (title: string, root: Topic) => Promise<void>;
}) {
  const [file, preview] = useState<ImportFile>();
  const [error, setError] = useState("");
  const [title, rename] = useState(source.name.replace(/\.[^.]+$/, "").slice(0, 160));
  const [busy, setBusy] = useState(false);
  const creating = useRef(false);
  useEffect(() => {
    let active = true;
    readMapFile(source).then((data) => { if (active) preview(data); },
      (error) => { if (active) setError(fileError(error)); });
    return () => { active = false; };
  }, [source]);
  function cancel() {
    if (!creating.current) close();
  }
  async function submit(root: Topic, view: "map" | "outline") {
    if (creating.current) return;
    creating.current = true;
    setBusy(true);
    setError("");
    try {
      await create(title.trim() || ui("思维笔记"), { ...root, pacView: view });
      close();
    } catch (error) {
      setError(error instanceof Error ? error.message : ui("创建失败，请重试"));
      creating.current = false;
      setBusy(false);
    }
  }
  return <Dialog title={ui("导入思维笔记")} className="mm-import mm-library-import" close={cancel}>
    <div className="mm-dialog-head"><strong>{ui("导入思维笔记")}</strong>
      <Tool name={ui("关闭")} icon={<I.close />} disabled={busy} onClick={cancel} />
    </div>
    {!!error && <p role="alert">{error}</p>}
    {!file && !error && <p role="status">{ui("正在读取文件…")}</p>}
    {file && <>
      <label className="mm-sheets">
        <span>{ui("名称")}</span>
        <input value={title} disabled={busy} maxLength={160} placeholder={ui("思维笔记")} onChange={(e) => rename(e.target.value)} />
      </label>
      <ImportPreview file={file} busy={busy}>{(data) =>
        <div className="mm-dialog-actions">
          <button type="button" disabled={busy} onClick={cancel}>{ui("取消")}</button>
          <button type="button" disabled={busy} onClick={() => void submit(data, "outline")}>{ui("导入为大纲")}</button>
          <button type="button" className="mm-primary" disabled={busy} onClick={() => void submit(data, "map")}>{ui("导入为导图")}</button>
        </div>}
      </ImportPreview>
    </>}
  </Dialog>;
}
