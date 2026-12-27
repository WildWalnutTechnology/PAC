import { useGT } from "gt-react";
import { LockKeyholeIcon } from "lucide-react";
import { useRef, useState } from "react";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { pacBridge } from "../account/pacAccountStore";
import { PillButton } from "../settings/ui";

export function LockClientButton() {
  const gt = useGT();
  const lock = pacBridge()?.lockClient;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const pending = useRef(false);
  if (!lock) return null;
  const label = gt`Lock PAC App`;
  const confirm = async () => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setFailed(false);
    try {
      if (await lock()) setOpen(false);
      else setFailed(true);
    } catch {
      setFailed(true);
    }
    pending.current = false;
    setBusy(false);
  };
  return (
    <>
      <PillButton
        tone="ghost"
        className="size-8 min-h-8 px-0 pointer-coarse:size-11"
        title={label}
        aria-label={label}
        onClick={() => {
          setFailed(false);
          setOpen(true);
        }}
      >
        <LockKeyholeIcon />
      </PillButton>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!pending.current) setOpen(next);
        }}
      >
        <DialogPopup className="max-w-md" showCloseButton={!busy}>
          <DialogHeader>
            <DialogTitle>{label}</DialogTitle>
            <DialogDescription>
              {gt`This ends remote screen sessions and temporary assistance. To return, use Touch ID if available or lock and unlock this computer.`}
            </DialogDescription>
            {failed && (
              <p
                role="alert"
                className="text-sm text-destructive"
              >{gt`Could not lock PAC App. Try again.`}</p>
            )}
          </DialogHeader>
          <DialogFooter>
            <PillButton
              tone="ghost"
              disabled={busy}
              onClick={() => setOpen(false)}
            >{gt`Cancel`}</PillButton>
            <PillButton disabled={busy} onClick={() => void confirm()}>
              {label}
            </PillButton>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}
