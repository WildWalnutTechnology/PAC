import { createContext } from "react";
import { touchSectionPath } from "./navigation";

export interface LibraryOrigin {
  computer: string | undefined;
  section: "chats" | "work";
  hash: string;
  position?: PhoneWorkPosition | undefined;
}

export const DuoWorkOrigin = createContext<{
  origin: LibraryOrigin | null;
  change: (next: LibraryOrigin) => void;
} | null>(null);

export type WorkTaskFilter = "all" | "attention" | "running" | "completed";

/** Store ids in this history entry, never conversation text, queries or absolute paths. */
export interface PhoneWorkPosition {
  computer: string;
  project?: string | undefined;
  review?: "projects" | "project" | undefined;
  group?: string | undefined;
  taskScope?: string | undefined;
  taskFilter?: WorkTaskFilter | undefined;
  changesProject?: string | undefined;
}

declare module "@tanstack/react-router" {
  interface HistoryState {
    pacPhoneWork?: PhoneWorkPosition;
  }
}

export function phoneWorkLocation(hash: string, position?: PhoneWorkPosition) {
  return {
    to: touchSectionPath("work"),
    hash: hash === "task-overview" || hash === "changes" || hash === "tasks" ? hash : "",
    state: position ? { pacPhoneWork: position } : {},
  };
}
