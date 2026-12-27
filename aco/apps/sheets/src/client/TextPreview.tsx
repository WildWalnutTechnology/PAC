import { ui } from "./i18n";
import { useEffect, useMemo, useState } from "react";
import { indexToCol } from "../shared/formula.js";
import { parseCsv } from "../shared/parseCsv.js";
import { decodeText } from "../shared/textImport.js";

type TextFile = { text: string; clipped: boolean; encoding: string };
const LIMIT = 256 * 1024;
const ROWS = 200, COLS = 32;

async function readText(url: string, signal: AbortSignal): Promise<TextFile> {
  const res = await fetch(url + "?preview=text", { signal, headers: { range: "bytes=0-" + (LIMIT - 1) } });
  if (res.status === 416 && res.headers.get("content-range") === "bytes */0") return { text: "", encoding: "UTF-8", clipped: false };
  if (!res.ok || !res.headers.get("content-type")?.startsWith("text/plain") || Number(res.headers.get("content-length")) > LIMIT)
    throw new Error(ui("无法读取附件，请稍后重试"));
  const data = await res.arrayBuffer();
  const clipped = Number(res.headers.get("content-range")?.split("/")[1]) > data.byteLength;
  const bytes = new Uint8Array(data);
  const { text, encoding } = decodeText(bytes, "auto", clipped);
  return { text, clipped, encoding: encoding.toUpperCase() };
}

export function TextPreview({ url, mime }: { url: string; mime: string }) {
  const [content, setContent] = useState<TextFile>();
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const table = mime === "text/csv" || mime === "text/tab-separated-values";
  const [raw, setRaw] = useState(false);
  useEffect(() => {
    const fetcher = new AbortController();
    setError(false);
    readText(url, fetcher.signal).then((result) => {
      if (!fetcher.signal.aborted) setContent(result);
    }).catch(() => { if (!fetcher.signal.aborted) setError(true); });
    return () => fetcher.abort();
  }, [url, attempt]);
  const rows: string[][] = useMemo(() => content && table
    ? parseCsv(content.text, mime === "text/csv" ? undefined : "\t", ROWS + 1) : [], [content, mime, table]);
  if (error) return <div className="preview-none">{ui("无法读取附件")} <button className="link-btn" onClick={() => setAttempt(attempt + 1)}>{ui("重新加载")}</button></div>;
  if (!content) return <div className="muted" role="status">{ui("正在读取附件…")}</div>;
  if (!content.text) return <div className="muted">{ui("文件内容为空")}</div>;
  const width = rows.reduce((w, row) => Math.max(w, row.length), 0);
  const columns = Array.from({ length: Math.min(width, COLS) }, (_, i) => i);
  const partial = content.clipped || (!raw && (rows.length > ROWS || width > COLS));
  return (
    <div className="attachment-text">
      <div className="attachment-pages">
        {table && <>
          <button className={"btn mini" + (raw ? "" : " selected")} aria-pressed={!raw} onClick={() => setRaw(false)}>{ui("表格")}</button>
          <button className={"btn mini" + (raw ? " selected" : "")} aria-pressed={raw} onClick={() => setRaw(true)}>{ui("原文")}</button>
        </>}
        {partial && <span className="muted" role="status">{ui("仅显示部分内容")}</span>}
        <span className="muted">{content.encoding}</span>
      </div>
      <div className="attachment-scroll" key={String(raw)} tabIndex={0}>
        {table && !raw ? <table aria-label={ui("附件内容")}>
          <thead><tr><th />{columns.map((i) => <th key={i} scope="col">{indexToCol(i)}</th>)}</tr></thead>
          <tbody>{rows.slice(0, ROWS).map((row, i) => (
            <tr key={i}>
              <th scope="row">{i + 1}</th>
              {columns.map((col) => <td key={col}>{row[col]}</td>)}
            </tr>
          ))}</tbody>
        </table> : <pre>{content.text}</pre>}
      </div>
    </div>
  );
}
