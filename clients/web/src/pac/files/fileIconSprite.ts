import { isPacProduct } from "../product";

/** Plain symbols remain addressable by <use> inside a hidden HTML subtree.
 * Keep paint servers in the original SVG so gradients (e.g. Next.js) still render. */
export function isolateFileIconSymbols(container: HTMLElement) {
  if (!isPacProduct()) return;
  const doc = container.ownerDocument;
  const hidden = doc.createElement("div");
  hidden.hidden = true;
  const sheet = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
  for (const symbol of container.querySelectorAll("svg > symbol")) {
    if (!symbol.querySelector("defs")) sheet.append(symbol);
  }
  hidden.append(sheet);
  container.append(hidden);
}
