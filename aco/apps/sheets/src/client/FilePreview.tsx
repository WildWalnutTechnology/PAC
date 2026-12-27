import { ui } from "./i18n";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { fileFormat, isBookFile } from "../shared/fileFormats.js";
import { createPortal } from "react-dom";
import { useNavigation } from "./navigation";
import { fileUrl, sizeText } from "./attachmentTransfer";
import { fileIcon } from "./AttachmentCard";
import { isFile } from "./attachmentLayout";
import { canCopy, canExport } from "./commands";
import { I } from "./icons";
import { TextPreview } from "./TextPreview";
import { PictureCanvas } from "./PictureViewer";
import { request } from "./api";
import { importDocument } from "./ImportFile";
import { WorkbookPreview, type FileSnapshot } from "./WorkbookPreview";
import type { WorkbookController } from "./workbook";
import type { FileRef } from "./types";

function workbookPath(ctl: WorkbookController, file: FileRef, action: "preview" | "import") {
  const params = new URLSearchParams({ name: file.name });
  if (ctl.versionId) params.set("version", ctl.versionId);
  return "api/workbooks/" + ctl.id + "/files/" + file.id + "/" + action + "?" + params;
}

function BookPreview({ path }: { path: string }) {
  const [data, setData] = useState<FileSnapshot>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    request(path, { signal: controller.signal, cache: "no-store" }).then((result) => {
      if (!result.sheets?.length || !result.results) throw new Error(ui("未能读取工作表"));
      if (!controller.signal.aborted) setData(result);
    }).catch((err) => { if (!controller.signal.aborted) setError(err.message ?? ui("无法预览附件")); });
    return () => controller.abort();
  }, [path, attempt]);
  if (error) return <div className="preview-none" role="alert">{error}
    <button className="link-btn" onClick={() => setAttempt(attempt + 1)}>{ui("重新加载")}</button>
  </div>;
  if (!data) return <div className="muted" role="status">{ui("正在读取工作表…")}</div>;
  return <WorkbookPreview {...data} />;
}

function FileContent({ ctl, file }: { ctl: WorkbookController; file: FileRef }) {
  const [failed, setFailed] = useState(false);
  const url = fileUrl(ctl, file);
  const mime = file.type.split(";")[0].trim().toLowerCase();
  if (failed) return <div className="preview-none" role="alert">{ui("无法预览该文件，请检查文件是否完整")}</div>;
  if (isFile(file) && isBookFile(file.name)) {
    if (!canExport(ctl)) return <div className="preview-none">{ui("创建者已关闭此表格的附件下载与转换权限")}</div>;
    if (file.size > 30 * 1024 * 1024) return <div className="preview-none">{ui("超过 30 MB 的工作簿请下载后查看")}</div>;
    return <BookPreview path={workbookPath(ctl, file, "preview")} />;
  }
  const fail = () => setFailed(true);
  if (/^image\/(png|jpe?g|gif|webp|bmp)$/.test(mime)) return <PictureCanvas attachment src={url} name={file.name} onError={fail} />;
  if (/^(text\/(plain|csv|tab-separated-values|markdown)|application\/json)$/.test(mime)) return <TextPreview url={url} mime={mime} />;
  if (mime === "application/pdf") return <iframe src={url + (canExport(ctl) ? "" : "#toolbar=0")} title={file.name} />;
  const controlsList = canExport(ctl) ? undefined : "nodownload";
  if (mime.startsWith("video/")) return <video src={url} controls controlsList={controlsList} onError={fail} />;
  if (mime.startsWith("audio/")) return <audio src={url} controls controlsList={controlsList} onError={fail} />;
  return (
    <div className="preview-none">
      {fileIcon(file)}
      <div>{canExport(ctl) ? ui("此类型暂不支持在线预览，请下载后查看。") : ui("此类型暂不支持在线预览，且创建者已关闭下载权限。")}</div>
    </div>
  );
}

type Props = { ctl: WorkbookController; file: FileRef; files?: FileRef[]; onClose: () => void };

export function FilePreview({ ctl, file, files, onClose }: Props) {
  const { open } = useNavigation();
  const dialog = useRef<HTMLDialogElement>(null);
  const [full, setFull] = useState(false);
  const list = files?.includes(file) ? files.filter(isFile) : [file];
  const [index, setIndex] = useState(() => Math.max(0, list.indexOf(file)));
  const current = list[index] ?? file;
  const convert = () => {
    if (!isFile(current) || !canExport(ctl)) return;
    onClose();
    importDocument({
      name: current.name, size: current.size, path: workbookPath(ctl, current, "import"),
      sample: async (size) => {
        const res = await fetch(fileUrl(ctl, current, true), { headers: { range: "bytes=0-" + (size - 1) } });
        if (!res.ok || Number(res.headers.get("content-length")) > size) throw new Error();
        return res.arrayBuffer();
      },
    }, open);
  };
  const step = (n: number) => setIndex((i) => Math.min(list.length - 1, Math.max(0, i + n)));
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !dialog.current?.querySelector(".preview-find")) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [onClose]);
  return createPortal(
    <dialog ref={dialog} className="file-preview" aria-label={ui("附件预览")} onCancel={onClose} onClick={(e) => {
      if (e.target === e.currentTarget) onClose();
    }} onKeyDown={(e) => {
      e.stopPropagation();
      if (e.target instanceof HTMLMediaElement || (e.target as Element).closest(".template-workbook") ||
          e.ctrlKey || e.metaKey || e.altKey || list.length < 2) return;
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        step(e.key === "ArrowLeft" ? -1 : 1);
      }
    }}>
      <div className={"file-preview-box" + (full ? " full" : "")}>
        <div className="file-preview-head">
          {fileIcon(current)}
          <span className="attachment-title" title={current.name}>{current.name}</span>
          <span className="muted">{sizeText(current.size)}</span>
          <span className="tb-flex" />
          {canExport(ctl) && isFile(current) && fileFormat(current.name) && current.size > 0 &&
            current.size <= 30 * 1024 * 1024 && <button className="btn mini file-convert" onClick={convert}>
              <I.gridlines size={14} />{ui("转为表格")}
            </button>}
          <button className="icon-btn" aria-label={full ? ui("退出全屏") : ui("全屏预览")} data-tip={full ? ui("退出全屏") : ui("全屏预览")} onClick={() => setFull(!full)}>
            <I.resize size={15} />
          </button>
          {canExport(ctl) && <a className="icon-btn" aria-label={ui("下载")} data-tip={ui("下载")} href={fileUrl(ctl, current, true)} download={current.name}>
            <I.download size={15} />
          </a>}
          <button className="icon-btn" aria-label={ui("关闭")} data-tip={ui("关闭")} onClick={onClose}><I.close size={16} /></button>
        </div>
        <div className="file-preview-body"
          onCopy={(e) => { if (!canCopy(ctl)) e.preventDefault(); }}
          onContextMenu={(e) => { if (!canExport(ctl) || !canCopy(ctl)) e.preventDefault(); }}>
          <FileContent key={current.id} ctl={ctl} file={current} />
        </div>
        {list.length > 1 && <div className="file-preview-footer">
          <button className="icon-btn" aria-label={ui("上一个附件")} disabled={!index} onClick={() => step(-1)}><I.chevronLeft /></button>
          <span aria-live="polite">{index + 1} / {list.length}</span>
          <button className="icon-btn" aria-label={ui("下一个附件")} disabled={index + 1 >= list.length} onClick={() => step(1)}><I.chevronRight /></button>
        </div>}
      </div>
    </dialog>,
    document.body,
  );
}
