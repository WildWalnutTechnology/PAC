import { ui } from "./i18n.js";
import { limits } from "./attributes.js";

/**
 * @typedef {{text: string, children: Outline[], done?: boolean, description?: string}} Outline
 * @returns {Outline[]}
 */
export function parseOutline(text) {
  /** @type {Outline[]} */
  const items = [];
  const stack = [];
  let count = 0;
  for (const line of String(text ?? "").replace(/^\uFEFF/, "").split(/\r\n?|\n/)) {
    if (!line.trim() || /^\s*[-=]{3,}\s*$/.test(line)) continue;
    const heading = /^(#{1,6})\s+(.+)/.exec(line);
    const indent = (line.match(/^\s*/)?.[0] ?? "").replaceAll("\t", "    ").length;
    const level = heading ? heading[1].length : 7 + indent;
    const desc = /^\s*> ?(.*)$/.exec(line);
    if (desc && stack.length && level > stack.at(-1).level) {
      const top = stack.at(-1).node;
      top.description = [top.description, desc[1]].filter((v) => v != null).join("\n");
      if (top.description.length > limits.description) throw new Error(ui("单个主题的描述过长"));
      continue;
    }
    const title = heading ? heading[2].trim() : line.trim().replace(/^(?:[-+*•]|\d+[.)])\s+/, "");
    const check = /^\[([xX ])\]\s+/.exec(title);
    const label = (check ? title.slice(check[0].length) : title).trim();
    if (!label) continue;
    if (label.length > limits.title) throw new Error(ui("单个主题最多 4096 个字符"));
    while (stack.length && stack.at(-1).level >= level) stack.pop();
    if (++count > limits.nodes || stack.length > limits.depth) throw new Error(ui("大纲超过 10,000 个主题或 80 层"));
    const node = { text: label, children: [], ...(check && check[1] !== " " ? { done: true } : {}) };
    (stack.at(-1)?.node.children ?? items).push(node);
    stack.push({ level, node });
  }
  return items;
}
