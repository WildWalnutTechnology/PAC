import { extractTerminalLinks, type TerminalLinkMatch } from "@t3tools/terminal-ghostty/links";
import { isPacProduct } from "../product";
import { devLinkMatches } from "./devLinks";

function extractLinks(line: string): TerminalLinkMatch[] {
  const links = extractTerminalLinks(line);
  const local: TerminalLinkMatch[] = [];
  for (const { href: text, start, end } of devLinkMatches(line)) {
    if (links.some((link) => link.kind === "url" && start < link.end && link.start < end)) continue;
    local.push({ kind: "url", text, start, end });
  }
  return local.length ? [...local, ...links] : links;
}

export function pacTerminalLinks() {
  return isPacProduct() ? { extractLinks } : {};
}
