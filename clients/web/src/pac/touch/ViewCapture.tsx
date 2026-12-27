import { useGT } from "gt-react";
import { ScanLineIcon } from "lucide-react";
import { useState } from "react";
import { toastManager } from "~/components/ui/toast";
import { useClientSettings } from "~/hooks/useSettings";

type Placement = "bar" | "session" | "rail";

export function ViewCapture({ placement = "bar" }: { readonly placement?: Placement }) {
  const capture = window.desktopBridge?.pac?.captureCurrentView;
  if (!capture || window.__pacFormFactor === undefined) return null;
  return <CaptureControl placement={placement} capture={capture} />;
}

function CaptureControl({
  placement,
  capture,
}: {
  readonly placement: Placement;
  readonly capture: () => Promise<void>;
}) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const enabled = useClientSettings((settings) => settings.snapShotEnabled);
  if (!enabled) return null;
  return (
    <button
      type="button"
      aria-label={gt`Attach a screenshot to the draft`}
      data-pac-view-capture={placement}
      className="grid size-11 shrink-0 place-items-center rounded-full active:bg-foreground/10"
      disabled={busy}
      onClick={(event) => {
        if (busy || !event.isTrusted) return;
        setBusy(true);
        void capture()
          .catch(() => {
            toastManager.add({ type: "error", title: gt`Snapshot failed` });
          })
          .finally(() => setBusy(false));
      }}
    >
      <ScanLineIcon size={19} strokeWidth={1.8} />
    </button>
  );
}
