import { useGT } from "gt-react";
import { CompassIcon } from "lucide-react";
import { PillButton } from "../settings/ui";
import type { ExtensionKind } from "./extensionCatalog.logic";
import { useDiscoverExtensions } from "./useMemoryNav";

export function DiscoverButton({ kind }: { readonly kind?: ExtensionKind }) {
  const gt = useGT();
  const discover = useDiscoverExtensions();
  return (
    <PillButton tone={kind ? "ghost" : "primary"} onClick={() => discover(kind)}>
      <CompassIcon />
      {gt`Marketplace`}
    </PillButton>
  );
}
