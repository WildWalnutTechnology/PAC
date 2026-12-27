// 自动分隔按引号外的实际列数判断。优先选择多行一致的分隔符，不把欧式小数里的逗号当成分列。
const candidates = ["\t", ",", ";", "|"];

function delimiterFor(text) {
  const rows = [];
  let quoted = false, counts = [0, 0, 0, 0];
  const end = () => {
    if (counts.some(Boolean)) rows.push(counts);
    counts = [0, 0, 0, 0];
  };
  for (let i = 0; i < Math.min(65536, text.length) && rows.length < 24; i++) {
    const ch = text[i];
    if (ch === '"') quoted = !quoted;
    if (quoted) continue;
    if (ch === "\n" || ch === "\r") end();
    else {
      const index = candidates.indexOf(ch);
      if (index !== -1) counts[index]++;
    }
  }
  if (text.length <= 65536) end();
  let best = 0, result = ",";
  for (const [i, token] of candidates.entries()) {
    const freq = new Map();
    let nonempty = 0, max = 0, columns = 0;
    for (const row of rows) {
      if (!row[i]) continue;
      nonempty++;
      const n = (freq.get(row[i]) ?? 0) + 1;
      freq.set(row[i], n);
      if (n > max) { max = n; columns = row[i]; }
    }
    if (i >= 2 && nonempty === 1 && !rows[0]?.[i]) continue;
    const score = nonempty * 10 + max * 5 + (rows[0]?.[i] ? 2 : 0) + (token === "\t" && nonempty ? 2 : 0) + Math.min(0.99, columns / 1000);
    if (score > best) { best = score; result = token; }
  }
  return result;
}

export function csvLayout(text, delimiter) {
  text = text.replace(/^\ufeff/, "");
  const line = /^sep=([,;|\t])(?:\r\n?|\n)/i.exec(text);
  if (line) text = text.slice(line[0].length);
  return { text, delimiter: delimiter ?? line?.[1] ?? delimiterFor(text) };
}

// 服务端逐行消费，预览读取固定行数。引号内的回车换行和转义引号原样保留。
export function* csvRows(text, delimiter, maxCols = Infinity, strict = false) {
  let row = [], start = 0, quoted = false, parts = "";
  const push = (i) => {
    if (row.length >= maxCols) throw new RangeError("数据超过 " + maxCols + " 列，请检查分隔符或拆分文件");
    row.push(parts + text.slice(start, i));
    parts = "";
    start = i + 1;
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') continue;
      parts += text.slice(start, i);
      if (text[i + 1] === '"') { parts += '"'; i++; }
      else quoted = false;
      start = i + 1;
    } else if (ch === '"' && start === i && !parts) {
      quoted = true;
      start++;
    } else if (ch === delimiter) push(i);
    else if (ch === "\n" || ch === "\r") {
      push(i);
      yield row;
      row = [];
      if (ch === "\r" && text[i + 1] === "\n") { i++; start++; }
    }
  }
  if (quoted && strict) throw new RangeError("文件末尾有未闭合的引号，请检查分隔符和原文件");
  if (start < text.length || parts || row.length || text.endsWith('"')) {
    push(text.length);
    yield row;
  }
}

export function parseCsv(text, delimiter, limit = Infinity) {
  const layout = csvLayout(text, delimiter);
  const rows = [];
  for (const row of csvRows(layout.text, layout.delimiter)) {
    rows.push(row);
    if (rows.length >= limit) break;
  }
  return rows;
}
