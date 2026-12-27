import { createContext, type ReactNode } from "react";
import { useRouter } from "@tanstack/react-router";
import { showDesktopHome } from "../desktop/desktopStore";
import { pacPagePath } from "../pages.logic";
import { pacHaptic } from "../shell/pacPhone";
import { usePacComputer } from "../usePacApi";
import type { DockSection } from "./TouchIcon";

export type PhoneLibrarySection = Exclude<DockSection, "files">;
export const PhoneDrawerContext = createContext<{ close: () => void; drafts: ReactNode } | null>(
  null,
);
export const PHONE_LIBRARY_DISMISS = "pac:phone-library-dismiss";
export const PHONE_LIBRARY_EVENT = "pac:phone-library";

// The embedded Bot header and the shell live in separate React trees.
export function requestPhoneLibrary(section: PhoneLibrarySection) {
  return !window.dispatchEvent(
    new CustomEvent(PHONE_LIBRARY_EVENT, { detail: section, cancelable: true }),
  );
}

export const RECENTS_PATH = ":recent";

export function touchSectionPath(section: DockSection) {
  return section === "files" ? pacPagePath("files", RECENTS_PATH) : pacPagePath("desktop", section);
}

export function isLibrarySection(value: string): value is Exclude<DockSection, "files"> {
  return value === "chats" || value === "work" || value === "assistants";
}

/** The same navigation is used from the home cards, the Dock and the visible return controls. */
export function useTouchNavigation() {
  const router = useRouter();
  const { computer } = usePacComputer();
  return {
    section: (value: DockSection) => {
      pacHaptic("selection");
      if (value !== "files" && requestPhoneLibrary(value)) return;
      void router.navigate({ href: touchSectionPath(value) });
    },
    home: () => {
      if (computer) showDesktopHome(computer.environmentId);
      pacHaptic("light");
      void router.navigate({ to: pacPagePath("desktop"), search: {} });
    },
  };
}
