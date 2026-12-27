import { useState } from "react";
import type { FileTabMode } from "~/rightPanelStore";
import { isPacProduct } from "../product";
import { usePacCompact } from "../shell/pacPhone";

/** A phone shows either a file or its tree. Keep the desktop split preference intact. */
export function usePhoneFileLayout(
  path: string | null,
  onOpenFile: (path: string, mode?: FileTabMode) => void,
) {
  const phone = usePacCompact() && isPacProduct();
  const [treeFor, setTreeFor] = useState<string | null>(null);
  const browsing = phone && path !== null && treeFor === path;
  return {
    phone,
    browsing,
    toggleTree: () => setTreeFor(browsing ? null : path),
    openFile: phone
      ? (next: string, mode?: FileTabMode) => {
          setTreeFor(null);
          onOpenFile(next, mode);
        }
      : onOpenFile,
    // Move focus to the panel itself. Giving focus to the search field or
    // the editor on entry zooms WKWebView and raises the software keyboard.
    panelProps: phone
      ? { "data-pac-phone-file": "", "data-workspace-focus-default": "", tabIndex: -1 }
      : {},
  };
}
