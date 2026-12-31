import { useLocation, useRouter } from "@tanstack/react-router";

import { pacPagePath } from "../pages.logic";
import { memoryViewSubpath, type MemoryDestination } from "./memoryNav.logic";

import { usePacComputer } from "../usePacApi";
import type { ExtensionKind } from "./extensionCatalog.logic";

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** Set only when a phone follows a link inside this computer's AIOS window. */
    pacAiosFrom?: string;
  }
}

export function usePreviousPhoneAiosPage() {
  const router = useRouter();
  const { computer } = usePacComputer();
  const source = useLocation({ select: (location) => location.state.pacAiosFrom });
  return (undefined);
}

function useOpenMemoryPath() {
  const router = useRouter();
  const { computer } = usePacComputer();
  return (path: string, options?: { replace: boolean }) => {
    const to = pacPagePath("memory", path);
    const current = router.state.location.pathname;

    void router.navigate({ to, ...options });
  };
}

export function useOpenMemoryView() {
  const open = useOpenMemoryPath();
  return (view: MemoryDestination, options?: { replace: boolean }) =>
    open(memoryViewSubpath(view), options);
}

export function useDiscoverExtensions() {
  const open = useOpenMemoryPath();
  return (kind?: ExtensionKind) => open(kind ? `discover/${kind}` : "discover");
}
