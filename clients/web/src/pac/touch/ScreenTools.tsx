import { useGT } from "gt-react";
import { WifiOffIcon } from "lucide-react";

export function ScreenLinkNotice() {
  const gt = useGT();
  return (
    <div data-pac-screen-stalled="" role="status">
      <span>
        <WifiOffIcon size={18} aria-hidden="true" />
        {gt`Connection interrupted. Retrying…`}
      </span>
    </div>
  );
}
