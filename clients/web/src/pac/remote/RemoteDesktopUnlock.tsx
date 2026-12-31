import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { LockKeyholeIcon } from "lucide-react";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Checkbox } from "~/components/ui/checkbox";
import { Input } from "~/components/ui/input";
import { useStableCallback } from "~/hooks/useStableCallback";
import type { HostControls, ScreenSession } from "../connection/remoteScreenSession";
import { PillButton } from "../settings/ui";

type UnlockSession = Pick<
  ScreenSession,
  "prepareUnlock" | "cancelUnlock" | "submitUnlock" | "revokeAutoUnlock"
>;

export const RemoteUnlockRequest = createContext<{
  readonly thread: string;
  claim(host: EnvironmentId, deviceId: string): number | null;
} | null>(null);

/** This form is local to the foreground controller. Keep the entry out of React
 * state, chat, saved credentials, analytics and ordinary remote input. */
export function RemoteDesktopUnlock(props: {
  readonly name: string;
  readonly deviceId: string;
  readonly environmentId: EnvironmentId | null | undefined;
  readonly session: RefObject<UnlockSession | null>;
  readonly status: HostControls["unlock"];
  readonly autoUnlock: HostControls["autoUnlock"];
}) {
  const gt = useGT();
  const enabled = props.autoUnlock === "on";
  const requester = useRef<UnlockSession | null>(null);
  const ready = props.status === "ready";
  const chat = useContext(RemoteUnlockRequest);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- consume a live panel request only after the controller can display the device's first frame
  useEffect(() => {
    if (!chat || !props.environmentId) return;
    const until = chat.claim(props.environmentId, props.deviceId);
    if (until === null) return;
    requester.current = props.session.current;
    requester.current?.prepareUnlock(until);
  }, [chat, props.deviceId, props.environmentId, props.session]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- immediately revoke a pending device preflight when the user leaves the control surface
  useLayoutEffect(() => {
    return () => requester.current?.cancelUnlock();
  }, []);

  if (props.status === null && !enabled) return null;
  const cancel = () => {
    requester.current?.cancelUnlock();
    requester.current = null;
  };
  const status = () => {
    switch (props.status) {
      case null:
        return gt`Auto-unlock is on for this chat`;
      case "checking":
        return gt`Checking the Mac login field…`;
      case "unavailable":
        return gt`Use the password field on the Mac screen to unlock it.`;
      case "sent":
        return gt`Waiting for the Mac to unlock…`;
      case "unconfirmed":
        return gt`Check the Mac screen. PAC won’t retry.`;
      default:
        return gt`Mac is locked`;
    }
  };

  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 bg-muted/50 px-4 py-2">
      <div role="status" className="flex min-w-0 items-center gap-2 text-sm">
        <LockKeyholeIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span>{status()}</span>
      </div>
      {enabled && (
        <PillButton onClick={() => props.session.current?.revokeAutoUnlock()}>
          {gt`Turn off auto-unlock`}
        </PillButton>
      )}
      {(props.status === "locked" || props.status === "unavailable" || ready) && (
        <PillButton
          tone="primary"
          onClick={() => {
            requester.current = props.session.current;
            requester.current?.prepareUnlock();
          }}
        >{gt`Unlock Mac`}</PillButton>
      )}
      {props.status === "checking" && <PillButton onClick={cancel}>{gt`Cancel`}</PillButton>}
      {ready && (
        <UnlockEntry
          name={props.name}
          allowAuto={props.autoUnlock === "off"}
          onCancel={cancel}
          onSubmit={(entry, remember) => {
            const target = requester.current;
            if (!target || target !== props.session.current) {
              cancel();
              return false;
            }
            return target.submitUnlock(entry, remember);
          }}
        />
      )}
    </div>
  );
}

// Mount a fresh, unchecked consent option for every prompt, including after timeouts.
function UnlockEntry(props: {
  readonly name: string;
  readonly allowAuto: boolean;
  readonly onCancel: () => void;
  readonly onSubmit: (entry: string, remember: boolean) => boolean;
}) {
  const gt = useGT();
  const formId = useId();
  const rememberId = useId();
  const [remember, setRemember] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const [invalid, setInvalid] = useState(false);
  const bindInput = useStableCallback((field: HTMLInputElement | null) => {
    input.current = field;
    if (!field) return;
    return () => {
      field.value = "";
      input.current = null;
    };
  });
  const cancel = () => {
    if (input.current) input.current.value = "";
    props.onCancel();
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) cancel();
      }}
    >
      <DialogPopup
        data-pac-task-dialog=""
        initialFocus={input}
        onKeyDown={(event) => event.stopPropagation()}
        onKeyUp={(event) => event.stopPropagation()}
        onPaste={(event) => event.stopPropagation()}
      >
        <DialogHeader>
          <DialogTitle>{gt`Unlock ${{ device: props.name }}`}</DialogTitle>
          <DialogDescription>
            {remember
              ? gt`PAC keeps the password in this window’s memory until you close it or revoke access. The agent never sees it.`
              : gt`PAC sends your password directly to this Mac once. The agent only sees the desktop status.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id={formId}
            autoComplete="off"
            onSubmit={(event) => {
              event.preventDefault();
              const field = input.current;
              if (!field) return cancel();
              const entry = field.value;
              field.value = "";
              if (!props.onSubmit(entry, remember && props.allowAuto)) setInvalid(true);
            }}
          >
            <label className="grid gap-2 text-sm">
              {gt`Mac login password`}
              <Input
                nativeInput
                ref={bindInput}
                type="password"
                required
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                aria-invalid={invalid}
                onInput={() => setInvalid(false)}
              />
            </label>
            {props.allowAuto && (
              <label htmlFor={rememberId} className="mt-4 flex items-start gap-2 text-sm">
                <Checkbox id={rememberId} checked={remember} onCheckedChange={setRemember} />
                <span>{gt`Allow this chat to unlock this Mac automatically`}</span>
              </label>
            )}
            {invalid && (
              <p role="alert" className="mt-2 text-xs text-destructive">
                {gt`Unable to send. Check the connection and the password length.`}
              </p>
            )}
          </form>
        </DialogPanel>
        <DialogFooter>
          <PillButton onClick={cancel}>{gt`Cancel`}</PillButton>
          <PillButton tone="primary" type="submit" form={formId}>
            {remember ? gt`Unlock and allow` : gt`Unlock once`}
          </PillButton>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
