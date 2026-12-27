import { createContext } from "react";

// The source viewer can offer whole lines and an exact text citation for the same selection.
// Scope their shared toolbar to one file panel, including when it lives in a pop-out.
export const FileQuoteSlot = createContext<{
  container: HTMLDivElement | null;
  setContainer: (element: HTMLDivElement | null) => void;
} | null>(null);
