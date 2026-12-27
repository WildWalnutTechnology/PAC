/** How roots and folders read in the UI language. */
import type { FileRoot } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";

import { breadcrumb } from "./files.logic";

/** A root's name in the UI language; projects keep their own title. */
export function useRootLabel() {
  const gt = useGT();
  return (root: FileRoot) =>
    root.id === "desktop"
      ? gt({ context: "the Desktop folder" })`Desktop`
      : root.id === "documents"
        ? gt({ context: "the Documents folder" })`Documents`
        : root.id === "downloads"
          ? gt({ context: "the Downloads folder" })`Downloads`
          : root.id === "uploads"
            ? gt({ context: "the folder where every file the user uploads lands" })`Uploads`
            : root.label;
}

/** 文稿 / 0916 报告: where a path sits, as the detail panel and search rows show it. */
export function useLocationLabel(roots: ReadonlyArray<FileRoot>) {
  const rootLabel = useRootLabel();
  return (folder: string) =>
    breadcrumb(folder, roots)
      .slice(1)
      .map((crumb) => (crumb.root ? rootLabel(crumb.root) : crumb.name))
      .join(" / ") || "~";
}

/** Keep project names as written. Localise only the well-known folders at home. */
export function useFileParentLabel() {
  const root = useRootLabel();
  return (path: string) => {
    const parts = path.split("/");
    const parent = parts.at(-2);
    if (!parent || parts.length !== 2) return parent;
    return root({ id: parent.toLowerCase(), label: parent });
  };
}
