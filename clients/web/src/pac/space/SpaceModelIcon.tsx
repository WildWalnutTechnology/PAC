import {
  chatgptLogo as openai,
  claudeLogo as claude,
  geminiLogo as gemini,
} from "~/components/mcp/appMonograms";
import { PacModelIcon } from "../shell/PacSidebarVisuals";
import type { PacModelKind } from "../shell/workspaceSidebar.logic";

const logos = { openai, claude, gemini };

export function SpaceModelIcon({
  kind,
  size,
}: {
  readonly kind: PacModelKind;
  readonly size: number;
}) {
  if (kind === "generic") {
    return <PacModelIcon kind={kind} size={size} className="text-pac-muted" />;
  }
  return (
    <img
      src={logos[kind]}
      data-pac-model={kind}
      alt=""
      draggable={false}
      width={size}
      height={size}
      className="shrink-0 rounded-sm ring-1 ring-foreground/10"
    />
  );
}
