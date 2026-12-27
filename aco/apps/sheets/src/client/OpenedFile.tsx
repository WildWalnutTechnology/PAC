import { ui } from "./i18n";
import { useEffect, useState } from "react";
import { request } from "./api";
import { sizeText } from "./attachmentTransfer";
import { I, SheetLogo } from "./icons";
import { importDocument, importFile } from "./ImportFile";
import { useNavigation } from "./navigation";
import { WorkbookPreview, type FileSnapshot } from "./WorkbookPreview";
import "./openedFile.css";

type State = { file?: File; snapshot?: FileSnapshot; error?: string };
const missing = ui("无法读取这份文件，请从 PAC 文件页重新打开。");
const tooLarge = ui("文件超过 30 MB，请拆分后打开。");

// 宿主只把已授权的当前文件发到此端口。路径只用于核对回包，绝不作为请求地址。
function getOpenedFile(target: string, name: string, signal: AbortSignal) {
  return new Promise<File>((resolve, reject) => {
    if (window.parent === window) return reject(new Error(missing));
    const channel = new MessageChannel();
    const port = channel.port1;
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      port.close();
    };
    const cancel = () => {
      port.postMessage("cancel");
      finish();
      reject(new Error(ui("读取已取消")));
    };
    const timer = window.setTimeout(() => {
      port.postMessage("cancel");
      finish();
      reject(new Error(ui("读取超时，请确认 PAC App 已更新后重试。")));
    }, 60000);
    signal.addEventListener("abort", cancel, { once: true });
    port.onmessage = ({ data }) => {
      finish();
      if (data?.target !== target) return reject(new Error(missing));
      if (data.tooLarge) return reject(new Error(tooLarge));
      if (!(data.file instanceof Blob) || !data.file.size) return reject(new Error(ui("文件为空，请选择有内容的表格。")));
      if (data.file.size > 30 * 1024 * 1024) return reject(new Error(tooLarge));
      resolve(new File([data.file], name, { type: data.file.type || "application/octet-stream" }));
    };
    window.parent.postMessage("pac.sheets.read-open-file", "*", [channel.port2]);
  });
}

export function OpenedFile({ target }: { target: string }) {
  const { open } = useNavigation();
  const name = target.split(/[\\/]/).at(-1) ?? target;
  const [attempt, retry] = useState(0);
  const [state, update] = useState<State>({});
  const { file, snapshot, error } = state;
  useEffect(() => {
    document.title = name + " · PAC Sheets";
    const controller = new AbortController();
    const { signal } = controller;
    const run = async () => {
      let source: File | undefined;
      try {
        source = await getOpenedFile(target, name, signal);
        if (signal.aborted) return;
        update({ file: source });
        const data = await request<FileSnapshot>("api/import-preview", {
          method: "POST", body: source, signal, cache: "no-store", redirect: "error",
          headers: { "x-filename": encodeURIComponent(name), "content-type": "application/octet-stream" },
        });
        if (!data.sheets?.length || !data.results) throw new Error(ui("没有可预览的工作表。"));
        if (!signal.aborted) update({ file: source, snapshot: data });
      } catch (e) {
        if (!signal.aborted) update({ file: source, error: e instanceof Error ? e.message : missing });
      }
    };
    const id = requestAnimationFrame(() => void run());
    return () => { cancelAnimationFrame(id); controller.abort(); };
  }, [attempt, target, name]);
  return (
    <main className="opened-file" aria-label={ui("表格文件预览")}>
      <header>
        <button className="icon-btn" aria-label={ui("返回表格列表")} onClick={() => open(null)}><I.back size={18} /></button>
        <SheetLogo size={25} />
        <div className="opened-file-info">
          <strong title={name}>{name}</strong>
          <span>{ui("只读预览")}{file ? " · " + sizeText(file.size) : ""}<span> {ui("· 导入副本后可编辑，原文件保持不变")}</span></span>
        </div>
        {file && <button className="btn primary" onClick={() => importDocument(file, open)}>{ui("导入副本")}</button>}
      </header>
      {snapshot ? <WorkbookPreview {...snapshot} file /> :
        <div className="template-none">
          {error ? <>
            <span role="alert">{error}</span>
            <div className="opened-file-actions">
              <button className="btn" onClick={() => { update({}); retry((n) => n + 1); }}>{ui("重新读取")}</button>
              {!file && <button className="btn primary" onClick={() => importFile(open)}>{ui("选择本地文件")}</button>}
            </div>
          </> : <span role="status">{file ? ui("正在生成预览…") : ui("正在读取文件…")}</span>}
        </div>}
    </main>
  );
}
