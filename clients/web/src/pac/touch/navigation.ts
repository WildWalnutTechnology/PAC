import type { EnvironmentId } from "@t3tools/contracts";
import { createContext } from "react";
import type { DockSection } from "./TouchIcon";

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** Only a desktop shortcut, never an ordinary drill-down in Files or Settings. */
    pacDesktopShortcut?: string;
    pacRemoteHardware?: string;
    /** Project overview opened over another page, scoped to the current computer. */
    pacSpaceOverview?: EnvironmentId;
  }
}

export type PhoneLibrarySection = Exclude<DockSection, "files">;
export const PhoneDrawerContext = createContext<{
  close: () => void;
  computer: EnvironmentId;
  actions: HTMLElement | null;
  drafts: readonly { id: string; title: string; open: () => void }[];
} | null>(null);

export function isLibrarySection(value: string): value is Exclude<DockSection, "files"> {
  return value === "chats" || value === "work" || value === "assistants";
}
