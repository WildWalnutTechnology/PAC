import { esc } from "./common.js";
function inline(text) {
  // Escape before adding the small set of inline styles the designer can return.
  return esc(text)
    .replace(/^#{1,4} (.+)$/gm, "<strong>$1</strong>")
    .replace(/\*\*([^*\n]{1,250})\*\*/g, "<strong>$1</strong>")
    .replace(/^-{3,}$/gm, "<hr>")
    .replace(/^[-*] /gm, "• ");
}

export function prose(text) {
  const rows = text.split("\n"),
    result = [];
  const cells = (line) =>
    line
      .trim()
      .replace(/^\||\|$/g, "")
      .split("|")
      .map((c) => c.trim());
  let plain = [];
  const flush = () => {
    const s = plain.join("\n").trim();
    if (s) result.push("<p>" + inline(s) + "</p>");
    plain = [];
  };
  for (let i = 0; i < rows.length; i++) {
    const next = rows[i + 1];
    if (
      !next ||
      !rows[i].includes("|") ||
      !next.includes("|") ||
      !cells(next).every((c) => /^:?-{2,}:?$/.test(c))
    ) {
      plain.push(rows[i]);
      continue;
    }
    flush();
    const head = cells(rows[i]);
    const body = [];
    i++;
    while (rows[i + 1]?.includes("|")) body.push(cells(rows[++i]));
    result.push(
      '<div class="comparison" tabindex="0"><table><thead><tr>' +
        head.map((c) => "<th>" + inline(c) + "</th>").join("") +
        "</tr></thead><tbody>" +
        body.map((row) => "<tr>" + row.map((c) => "<td>" + inline(c) + "</td>").join("") + "</tr>").join("") +
        "</tbody></table></div>",
    );
  }
  flush();
  return result.join("");
}
