// 子页面列表（飞书「使用子页面列表」）：实时列出当前文档的子文档。只存显示方式，子文档由文档树决定。
import { leafBlock } from "./nodes.js";

export const SubpagesBlock = leafBlock({
  name: "subpagesBlock",
  directive: "subpages",
  attrs: { title: "子页面", view: "list" },
});
