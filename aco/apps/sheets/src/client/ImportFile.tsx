import { ui, sheetError, conversionMessage } from "./i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { acceptFiles, fileFormat, importHint, isTextFormat } from "../shared/fileFormats.js";
import { indexToCol } from "../shared/formula.js";
import { formatValue } from "../shared/format.js";
import { MAX_COLS } from "../shared/gridLimits.js";
import { csvLayout, csvRows } from "../shared/parseCsv.js";
import { csvFieldValue, decodeText, ENCODINGS, SEPARATORS } from "../shared/textImport.js";
import { workbookCreator } from "./creation";
import { useUnloadWarning } from "./navigation";
import { sizeText } from "./attachmentTransfer";
import { I, SheetLogo } from "./icons";
import { Dialog, showDialog, toast } from "./ui";
import "./importFile.css";

const MAX_FILE = 30 * 1024 * 1024;
const SAMPLE = 256 * 1024, ROWS = 20, COLUMNS = 12;
const separators = { comma: ui("逗号"), tab: ui("制表符"), semicolon: ui("分号"), pipe: ui("竖线"), space: ui("空格") };
type Separator = keyof typeof SEPARATORS;
type Encoding = keyof typeof ENCODINGS;
type Done = (id: string) => void;
type Source = File | { name: string; size: number; path: string; sample: (bytes: number) => Promise<ArrayBuffer> };

export function importFile(onDone: Done) {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = acceptFiles;
  input.onchange = () => {
    const file = input.files?.[0];
    if (file) importDocument(file, onDone);
  };
  input.click();
}

export function importDocument(file: Source, onDone: Done) {
  if (!fileFormat(file.name)) return toast(importHint, "error");
  if (!file.size) return toast(ui("文件为空，请选择有内容的表格"), "error");
  if (file.size > MAX_FILE) return toast(ui("文件不能超过 30 MB"), "error");
  showDialog((close) => <ImportFile file={file} onDone={onDone} close={close} />);
}

function preview(bytes: Uint8Array | undefined, clipped: boolean, encoding: string, delimiter?: string) {
  if (!bytes) return;
  try {
    const decoded = decodeText(bytes, encoding, clipped);
    const layout = csvLayout(decoded.text, delimiter);
    const rows: string[][] = [];
    let more = clipped;
    for (const row of csvRows(layout.text, layout.delimiter, MAX_COLS, !clipped)) {
      if (rows.length >= ROWS) { more = true; break; }
      rows.push(row);
    }
    const width = rows.reduce((n, row) => Math.max(n, row.length), 0);
    const separator = (Object.keys(SEPARATORS) as Separator[]).find((key) => SEPARATORS[key] === layout.delimiter);
    return { rows, width, more, encoding: decoded.encoding as Encoding, separator };
  } catch (error) {
    return { error: error instanceof Error ? sheetError(error.message) : ui("未能预览文件") };
  }
}

function display(field: string, text: boolean) {
  if (!field || text) return field;
  const { value, nf } = csvFieldValue(field);
  return typeof value === "string" ? value : formatValue(value, nf);
}

function ImportFile({ file, close, onDone }: { file: Source; close: () => void; onDone: Done }) {
  const format = fileFormat(file.name)!;
  const csv = isTextFormat(format);
  const label = format.startsWith("xls") ? "Excel" : format === "numbers" ? "Numbers" : format.toUpperCase();
  const [encoding, setEncoding] = useState<"auto" | Encoding>("auto");
  const [separator, setSeparator] = useState<"auto" | Separator>("auto");
  const [text, setText] = useState(false);
  const [columns, setColumns] = useState(new Set<number>());
  const [page, setPage] = useState(0);
  const [sample, setSample] = useState<Uint8Array>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState(0);
  const [checking, setChecking] = useState(false);
  const transfer = useRef<AbortController | null>(null);
  const [create] = useState(workbookCreator);
  const started = useRef(false);
  const delimiter = separator === "auto" ? (/\.tsv$/i.test(file.name) ? "\t" : undefined) : SEPARATORS[separator];
  const data = useMemo(() => preview(sample, file.size > SAMPLE, encoding, delimiter), [sample, file.size, encoding, delimiter]);
  const pages = Math.ceil((data?.width ?? 0) / COLUMNS);
  const visible = Array.from({ length: Math.max(0, Math.min(COLUMNS, (data?.width ?? 0) - page * COLUMNS)) }, (_, i) => page * COLUMNS + i);
  const submit = async () => {
    if (transfer.current || (csv && !data?.rows)) return;
    const controller = new AbortController();
    transfer.current = controller;
    setError("");
    setSent(0);
    setChecking(false);
    setPending(true);
    try {
      const importOptions = csv ? { encoding, separator, text, columns: text ? [] : [...columns].sort((a, b) => a - b) } : undefined;
      const verifying = () => setChecking(true);
      const upload = { signal: controller.signal, progress: setSent };
      const body = file instanceof File ? await create("api/import", { file, importOptions, upload, verifying })
        : await create(file.path, { importOptions, verifying });
      close();
      if (controller.signal.aborted) {
        toast(ui("文件已经导入，可在「最近访问」中打开"), "ok", { label: ui("打开表格"), run: () => onDone(body.id) });
        return;
      }
      const note = body.conversionNote ? " · " + conversionMessage(body.conversionNote) : "";
      if (file instanceof File) {
        toast(ui("导入完成{0}", note), "ok", undefined, note ? 8000 : undefined);
        onDone(body.id);
      } else {
        toast(ui("已转为独立表格，原附件保留{0}", note), "ok", { label: ui("打开表格"), run: () => onDone(body.id) }, 8000);
      }
    } catch (e) {
      setError(e instanceof Error ? sheetError(e.message) : ui("导入失败"));
      setPending(false);
    } finally {
      transfer.current = null;
    }
  };
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (!csv) {
      // Excel 沿用直接上传。新接入的格式先展示转换范围，确认后再上传。
      if (format.startsWith("xls")) void submit();
      return;
    }
    const read = file instanceof File ? file.slice(0, SAMPLE).arrayBuffer() : file.sample(SAMPLE);
    read.then((data) => setSample(new Uint8Array(data))).catch(() => setError(ui("无法读取文件，请重新选择")));
  }, []);
  const reset = () => {
    setError("");
    setPage(0);
    setColumns(new Set());
  };
  useUnloadWarning(pending);
  const message = data?.error ?? error;
  const uploading = pending && file instanceof File && sent < file.size && !checking;
  const percent = Math.floor(sent / file.size * 100);
  return (
    <Dialog title={ui("导入 {0}", label)} width={csv ? 810 : 440}
      closeDisabled={pending && !uploading} cancelText={uploading ? ui("停止上传") : ui("取消")}
      onClose={() => { if (!pending) close(); else if (uploading) transfer.current?.abort(); }}
      onOk={submit} okDisabled={pending || (csv && !data?.rows)} okText={pending ? ui("正在导入…") : error ? ui("重新导入") : ui("导入")}>
      <div className="file-import" aria-busy={pending}>
        <div className="file-import-name"><SheetLogo size={20} /><strong title={file.name}>{file.name}</strong><span>{sizeText(file.size)}</span></div>
        {format === "numbers" && <div className="file-import-note">{ui("读取未加密的单文件工作簿。公式按上次保存的结果导入，图表和部分格式会被省略。")}</div>}
        {format === "ods" && <div className="file-import-note">{ui("保留工作表、单元格、常用公式与基本格式。图表和宏不会导入。")}</div>}
        {pending && <div className="file-import-status" role="status" aria-label={ui("正在导入文件")}>
          <span>{checking ? ui("正在核对导入结果…") : uploading ? ui("正在上传 {0} / {1}", sizeText(sent), sizeText(file.size)) : ui("正在解析并保存…")}</span>
          {uploading && <strong>{percent}%</strong>}
          <div className="file-import-progress" role="progressbar" aria-label={uploading ? ui("上传进度") : ui("导入进度")}
            aria-valuemin={0} aria-valuemax={100} aria-valuenow={uploading ? percent : undefined}>
            {uploading && <div style={{ width: percent + "%" }} />}
          </div>
        </div>}
        {csv && <>
          <div className="file-import-options">
            <label>{ui("文件编码")}
              <select aria-label={ui("文件编码")} className="input" data-local-enter value={encoding} disabled={pending}
                onChange={(e) => { setEncoding(e.target.value as typeof encoding); reset(); }}>
                <option value="auto">{ui("自动识别")}{encoding === "auto" && data?.encoding ? " · " + ENCODINGS[data.encoding].split(/[（(]/)[0] : ""}</option>
                {Object.entries(ENCODINGS).map(([key, value]) => <option key={key} value={key}>{ui(value)}</option>)}
              </select>
            </label>
            <label>{ui("分隔符")}
              <select aria-label={ui("分隔符")} className="input" data-local-enter value={separator} disabled={pending}
                onChange={(e) => { setSeparator(e.target.value as typeof separator); reset(); }}>
                <option value="auto">{ui("自动识别")}{separator === "auto" && data?.separator ? " · " + separators[data.separator] : ""}</option>
                {Object.entries(separators).map(([key, value]) => <option key={key} value={key}>{ui(value)}</option>)}
              </select>
            </label>
            <label className="check-row">
              <input type="checkbox" data-local-enter checked={text} disabled={pending} onChange={(e) => setText(e.target.checked)} />
              {ui("全部按纯文本导入")}
            </label>
          </div>
          {data?.rows && <>
            <div className="file-import-hint">
              <span>{ui("数据预览")}</span>
              <small>{data.more ? ui("仅显示前 {0} 行", data.rows.length) : ui("{0} 行", data.rows.length)} · {ui("{0} 列", data.width)}</small>
              {pages > 1 && <>
                <span className="tb-flex" />
                <button className="icon-btn" aria-label={ui("上一组列")} disabled={!page} onClick={() => setPage(page - 1)}><I.chevronLeft /></button>
                <span>{page + 1} / {pages}</span>
                <button className="icon-btn" aria-label={ui("下一组列")} disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}><I.chevronRight /></button>
              </>}
            </div>
            <div className="file-import-table" key={page}>
              <table>
                <thead><tr><th />{visible.map((c) => {
                  const plain = text || columns.has(c);
                  return <th key={c}><button aria-pressed={plain} disabled={pending || text} aria-label={ui("{0} 列纯文本", indexToCol(c))} onClick={() => {
                    const next = new Set(columns);
                    if (plain) next.delete(c);
                    else next.add(c);
                    setColumns(next);
                  }}>{indexToCol(c)}<span>{plain ? ui("纯文本") : ui("常规")}</span></button></th>;
                })}</tr></thead>
                <tbody>{data.rows.map((row, r) => (
                  <tr key={r}><th>{r + 1}</th>{visible.map((c) => {
                    const field = row[c] ?? "";
                    const result = display(field, text || columns.has(c));
                    return <td key={c} title={field.slice(0, 2048)}>{result.slice(0, 512)}</td>;
                  })}</tr>
                ))}</tbody>
              </table>
            </div>
            <div className="file-import-note">{text ? ui("所有列都保留原始文字。") : ui("点击列标题可切换为纯文本，保留原始编号和日期。")} {ui("以等号开头的内容按文字导入。")}</div>
          </>}
          {!data && !message && <span className="muted" role="status">{ui("正在读取预览…")}</span>}
        </>}
        {message && <div className="field-error" role="alert">{message}</div>}
      </div>
    </Dialog>
  );
}
