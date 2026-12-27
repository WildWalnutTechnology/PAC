import type { MemoryKind } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";

export function useMemoryTypeLabel() {
  const gt = useGT();
  return (type: MemoryKind): string => {
    if (type === "agent_case") return gt`Agent cases`;
    if (type === "agent_skill") return gt`Learned skills`;
    return gt`Episodes`;
  };
}
