import { useNavigate } from "@tanstack/react-router";

import { pacPagePath } from "../pages.logic";
import { memoryViewSubpath, type MemoryDestination } from "./memoryNav.logic";
import type { ExtensionKind } from "./extensionCatalog.logic";

/** Opens one view of AIOS. */
export function useOpenMemoryView(): (view: MemoryDestination) => void {
  const navigate = useNavigate();
  return (view) => {
    void navigate({ to: pacPagePath("memory", memoryViewSubpath(view)) });
  };
}

export function useDiscoverExtensions() {
  const navigate = useNavigate();
  return (kind?: ExtensionKind) => {
    void navigate({ to: pacPagePath("memory", kind ? `discover/${kind}` : "discover") });
  };
}
