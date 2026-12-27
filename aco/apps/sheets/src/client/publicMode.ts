/** 从公开链接（?share=…）打开时的链接标识。这时整个界面只读，数据只来自这一个链接。 */
export const publicToken = /^[A-Za-z0-9_-]{24}$/.exec(
  typeof location === "undefined" ? "" : new URLSearchParams(location.search).get("share") ?? "",
)?.[0] ?? "";

/** 编辑器照常请求表格接口，公开页只有图片和附件两种，换成链接自己的地址。 */
export function publicPath(path: string) {
  if (path === "api/net") return `api/public/${publicToken}/net`;
  const file = /^api\/workbooks\/[^/]+\/(files\/.+)$/.exec(path);
  return file ? `api/public/${publicToken}/${file[1]}` : path;
}
