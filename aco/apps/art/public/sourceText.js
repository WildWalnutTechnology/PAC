// Files stay in the browser. Only the excerpt the user has inserted into
// the editable brief becomes part of the eventual request.
export const sources = {
  data: { name: "投放表格", accept: ".csv,.tsv,.txt" },
  subtitles: { name: "台词或字幕", accept: ".srt,.vtt,.txt" },
  research: { name: "研究资料", accept: ".txt,.md,.csv,.tsv" },
};
function tableRows(text, sep) {
  const rows = [];
  let row = [],
    cell = "",
    inQuotes = false;
  for (let i = 0; i <= text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else inQuotes = false;
      } else if (ch !== undefined) cell += ch;
    } else if (ch === '"' && !cell) inQuotes = true;
    else if (ch === sep || ch === "\n" || ch === undefined) {
      row.push(cell.trim().replace(/\s+/g, " "));
      if (row.length > 80) throw Error("请保留与设计评审有关的列，最多 80 列。");
      cell = "";
      if (ch !== sep) {
        if (row.some(Boolean)) rows.push(row);
        row = [];
      }
    } else cell += ch;
  }
  if (inQuotes || rows.length < 2 || rows[0].length < 2 || rows.some((r) => r.length !== rows[0].length))
    throw Error("请检查表头、分隔符、引号和每行的列数。");
  return rows.map((r) => r.join("\t"));
}
export function sourceRows(raw, extension, kind) {
  if (!sources[kind]?.accept.split(",").includes(extension)) throw Error("此技能不支持这类文件。");
  const text = raw
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .trim();
  if (!text || text.includes("\0")) throw Error("请选择非空的 UTF-8 文本文件。");
  if (extension === ".csv" || extension === ".tsv") {
    const [header, ...items] = tableRows(text, extension === ".tsv" ? "\t" : ",");
    return { header, items, unit: "行", limit: 200 };
  }
  if (extension === ".srt" || extension === ".vtt") {
    const items = text
      .split(/\n[ \t]*\n/)
      .filter((t) => t.includes("-->"))
      .map((t) => {
        const lines = t.trim().split("\n");
        const index = lines.findIndex((s) => s.includes("-->"));
        if (
          !/^(?:\d+:)?\d{2}:\d{2}[.,]\d{3}\s+-->\s+(?:\d+:)?\d{2}:\d{2}[.,]\d{3}/.test(lines[index]) ||
          index === lines.length - 1
        )
          throw Error("请检查字幕时间码和台词。");
        return lines.slice(index).join(" ");
      });
    if (!items.length) throw Error("没有找到带时间码的字幕。");
    return { items, unit: "条字幕", limit: 24 };
  }
  return { items: text.split("\n"), unit: "行", limit: 200 };
}
export function excerpt(source, first, last) {
  const { items, header, limit } = source;
  if (
    !Number.isInteger(first) ||
    !Number.isInteger(last) ||
    first < 1 ||
    last < first ||
    last > items.length ||
    last - first + 1 > limit
  )
    throw Error("请选择有效范围，每次最多 " + limit + source.unit + "。");
  return [header, ...items.slice(first - 1, last)].filter(Boolean).join("\n");
}

export function enableSources(brief, kind, onChange, report) {
  const spec = sources[kind];
  if (!spec) return;
  const input = brief.elements.brief;
  const wrap = document.createElement("div");
  wrap.className = "brief-source";
  wrap.innerHTML =
    '<button type="button" class="secondary">导入' +
    spec.name +
    '</button><input hidden type="file" accept="' +
    spec.accept +
    '">' +
    "<small>" +
    spec.accept.slice(1).replaceAll(",.", " / ").toUpperCase() +
    " · UTF-8 · 256 KB 以内</small>" +
    '<section hidden><strong></strong><div><label>从 <input type="number" min="1"></label>' +
    '<label>到 <input type="number" min="1"></label></div><pre></pre><small aria-live="polite"></small>' +
    '<div><button type="button" class="secondary">取消</button><button type="button" class="primary">插入描述</button></div></section>';
  if (kind === "data") input.closest("label").before(wrap);
  else input.closest("label").after(wrap);
  const file = wrap.querySelector("input[type=file]");
  const section = wrap.querySelector("section");
  const [from, to] = section.querySelectorAll("input");
  const preview = section.querySelector("pre");
  const notice = section.querySelector("small");
  const [choose, cancel, insert] = wrap.querySelectorAll("button");
  let source;
  function refresh() {
    if (!source) return;
    try {
      const part = excerpt(source, from.valueAsNumber, to.valueAsNumber);
      const result = [input.value.trim(), part].filter(Boolean).join("\n\n");
      preview.textContent = part;
      insert.disabled = result.length > input.maxLength;
      notice.textContent = insert.disabled ? "超过描述长度，请缩小范围。" : "仅插入所选文字，检查后再发送。";
      if (!insert.disabled) return result;
    } catch (e) {
      preview.textContent = "";
      notice.textContent = e.message;
      insert.disabled = true;
    }
  }
  function clear() {
    section.hidden = true;
    source = undefined;
    preview.textContent = "";
    file.value = "";
    onChange();
  }
  choose.onclick = () => file.click();
  cancel.onclick = clear;
  input.addEventListener("input", refresh);
  section.oninput = refresh;
  insert.onclick = () => {
    const result = refresh();
    if (!result) return;
    input.value = result;
    clear();
    input.focus();
    input.setSelectionRange(result.length, result.length);
  };
  file.onchange = async () => {
    const f = file.files[0];
    if (!f) return;
    clear();
    choose.disabled = true;
    try {
      if (f.size > 256 * 1024) throw Error("文件超过 256 KB，请导出需要的部分。");
      const text = new TextDecoder("utf-8", { fatal: true }).decode(await f.arrayBuffer());
      if (!brief.isConnected) return;
      source = sourceRows(text, f.name.slice(f.name.lastIndexOf(".")).toLowerCase(), kind);
      const n = source.items.length;
      section.querySelector("strong").textContent =
        n + " " + source.unit + (source.header ? " · 自动保留表头" : "");
      from.max = to.max = n;
      from.value = 1;
      to.value = Math.min(n, source.limit);
      section.hidden = false;
      refresh();
      onChange();
    } catch (e) {
      report(e instanceof TypeError ? "请先将文件保存为 UTF-8。" : e.message);
    } finally {
      choose.disabled = false;
    }
  };
}
