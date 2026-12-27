import { devBrowserUrl, hasDevBrowserCredentials } from "@t3tools/pac-contracts";
import type { Element, ElementContent } from "hast";
import { isPacProduct } from "../product";

// Words leaves some IPv6 URLs in prose. Match host:port as a whole and let the shared URL parser decide locality.
const address =
  /(?<![^\s=([{<"'`“‘（【：，、。；])(?:(?:https?:)?\/\/)?(?:[\w.-]+|\[[\da-f:.]+\]):\d[^\s<>"'`()\]},“”‘’（）【】：，、。；！？]*/giu;

export function* devLinkMatches(value: string) {
  for (const { 0: token, index: start } of value.matchAll(address)) {
    const raw = token.replace(/[.,:;!?*]+$/u, "");
    const href = devBrowserUrl(raw);
    if (href) yield { href, start, end: start + raw.length };
  }
}

export function linkPacDevUrls(
  parts: ElementContent[],
  link: (href: string, label: string) => Element,
) {
  if (!isPacProduct()) return parts;
  return parts.flatMap((part): ElementContent[] => {
    if (part.type !== "text") return [part];
    const linked: ElementContent[] = [];
    let offset = 0;
    for (const { href, start, end } of devLinkMatches(part.value)) {
      if (start > offset) linked.push({ type: "text", value: part.value.slice(offset, start) });
      linked.push(link(href, part.value.slice(start, end)));
      offset = end;
    }
    if (!offset) return [part];
    if (offset < part.value.length) linked.push({ type: "text", value: part.value.slice(offset) });
    return linked;
  });
}

/** Words percent-escapes IPv6 brackets even without a scheme. Leave URL data encoded. */
export function pacMarkdownDevUrl(href: string) {
  if (!isPacProduct() || /^(?:data|blob|file):/i.test(href)) return undefined;
  return devBrowserUrl(
    href.replace(/^((?:https?:)?\/\/)?%5B([\da-f:.]+)%5D(?=(?::\d+)?(?:[/?#]|$))/i, "$1[$2]"),
  );
}

export function pacMarkdownLinkHref(href: string) {
  return /^https?:/i.test(href) ? href : (pacMarkdownDevUrl(href) ?? href);
}

export function pacLinkTooltip(href: string, host: string) {
  return isPacProduct() && hasDevBrowserCredentials(href) ? host : href;
}

/** At the start of a line, Markdown consumes [::1]:5173 as a reference definition.
 * Keep the byte offsets intact and restore the bracket before parsing the rendered HTML. */
export function renderPacMarkdown(markdown: string, render: (text: string) => string) {
  if (!markdown.includes("]:") || !isPacProduct() || markdown.includes("\u001f")) {
    return render(markdown);
  }
  const source = markdown.replace(
    /^([ \t>]*)(\[[\da-f:.]+\]:\d+)/gim,
    (line, prefix: string, host: string) =>
      devBrowserUrl(host) ? `${prefix}\u001f${host.slice(1)}` : line,
  );
  return source === markdown ? render(markdown) : render(source).replaceAll("\u001f", "[");
}
