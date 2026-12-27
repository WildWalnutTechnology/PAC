import { Popover } from "@base-ui/react/popover";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  ArrowLeftRightIcon,
  CheckIcon,
  ChevronLeftIcon,
  CircleHelpIcon,
  LogOutIcon,
  SettingsIcon,
  UserRoundIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { AccountAvatar } from "../account/AccountAvatar";
import { pacBridge } from "../account/pacAccountStore";
import { switchPacComputer } from "../connection/computerActions";
import { pacPagePath } from "../pages.logic";
import { isPacWeb } from "../product";
import { useCloudComputerChoices } from "../settings/useBridgeComputer";
import { usePacAccount } from "../shell/accountBridge";
import { usePacComputer } from "../usePacApi";
import { signOutWebComputer } from "../web/browserSession";

function Computers({ close }: { readonly close: () => void }) {
  const gt = useGT();
  const router = useRouter();
  const { computers, computer } = usePacComputer();
  const choices =
    useCloudComputerChoices(computers) ??
    computers.map((item) => ({
      ...item,
      id: item.environmentId,
      enabled: true,
      choose: () => switchPacComputer(item),
    }));
  return (
    <>
      {choices.map((choice) => {
        const selected = computer && choice.environmentId === computer.environmentId;
        return (
          <button
            type="button"
            key={choice.id}
            disabled={!choice.enabled}
            aria-pressed={!!selected}
            onClick={() => {
              close();
              if (!selected || choice.status !== "online") choice.choose();
            }}
          >
            <span className="truncate">{choice.label}</span>
            {selected && <CheckIcon size={19} />}
          </button>
        );
      })}
      <button
        type="button"
        onClick={() => {
          close();
          void router.navigate({ to: pacPagePath("computers") });
        }}
      >{gt`Computers`}</button>
    </>
  );
}

function Panel({ children }: { readonly children: ReactNode }) {
  const gt = useGT();
  return (
    <Popover.Portal>
      <Popover.Backdrop className="fixed inset-0 z-[120] bg-pac-ink/15 backdrop-blur-xs" />
      <Popover.Positioner
        side="bottom"
        align="end"
        sideOffset={10}
        collisionPadding={14}
        className="z-[121]"
      >
        <Popover.Popup data-pac-phone-account-panel="" className="outline-none">
          {children}
          <Popover.Close className="sr-only focus:not-sr-only focus:mx-auto focus:block focus:min-h-11 focus:min-w-11">
            {gt`Close`}
          </Popover.Close>
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  );
}

export function PhoneComputerSwitch({ children }: { readonly children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover.Root modal open={open} onOpenChange={setOpen}>
      <Popover.Trigger data-pac-phone-switch="">{children}</Popover.Trigger>
      <Panel>
        <div>
          <Computers close={() => setOpen(false)} />
        </div>
      </Panel>
    </Popover.Root>
  );
}

export function PhoneAccount() {
  const gt = useGT();
  const router = useRouter();
  const account = usePacAccount();
  const bridge = pacBridge();
  const signOut = isPacWeb()
    ? signOutWebComputer
    : account && bridge
      ? () => bridge.signOut()
      : null;
  const [panel, setPanel] = useState<"account" | "computers" | "signout" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const name = account?.name ?? account?.email ?? gt`Account`;
  const settings = (subpath = "") => {
    setPanel(null);
    void router.navigate({ to: pacPagePath("settings", subpath) });
  };
  return (
    <Popover.Root
      modal
      open={panel !== null}
      onOpenChange={(open) => {
        setError(null);
        setPanel(open ? "account" : null);
      }}
    >
      <Popover.Trigger
        data-pac-account-menu=""
        data-phone-account-button=""
        className="shrink-0 rounded-full"
        aria-label={name}
      >
        <AccountAvatar
          account={account}
          className="size-11 border-0 text-lg font-semibold text-white"
        />
      </Popover.Trigger>
      <Panel>
        <div data-phone-account-name="" className="flex items-center gap-3 px-4 py-5">
          <AccountAvatar
            account={account}
            className="size-[52px] border-0 text-xl font-semibold text-white"
          />
          <div className="min-w-0">
            <p className="truncate text-lg font-semibold">{name}</p>
            {account?.name && (
              <p className="truncate text-sm text-(--pac-touch-quiet)">{account.email}</p>
            )}
          </div>
        </div>
        <div>
          {panel === "computers" ? (
            <>
              <button type="button" onClick={() => setPanel("account")}>
                {gt`Back`}
                <ChevronLeftIcon />
              </button>
              <Computers close={() => setPanel(null)} />
            </>
          ) : panel === "signout" && signOut ? (
            <>
              <p className="px-5 py-4">{gt`Sign out of this device?`}</p>
              {error && (
                <p role="alert" className="px-5 pb-2 text-sm text-destructive">
                  {error}
                </p>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => setPanel("account")}
              >{gt`Cancel`}</button>
              <button
                type="button"
                disabled={busy}
                data-pac-account-sign-out-confirm=""
                className="text-destructive"
                onClick={async () => {
                  setBusy(true);
                  try {
                    await signOut();
                    setPanel(null);
                  } catch (cause) {
                    setError(cause instanceof Error ? cause.message : String(cause));
                  }
                  setBusy(false);
                }}
              >
                {gt`Sign out`}
                <LogOutIcon />
              </button>
            </>
          ) : (
            <>
              <button type="button" onClick={() => settings("account")}>
                {gt`Account and subscription`}
                <UserRoundIcon />
              </button>
              <button type="button" onClick={() => setPanel("computers")}>
                {gt`Switch cloud computer`}
                <ArrowLeftRightIcon />
              </button>
              <button type="button" onClick={() => settings()}>
                {gt`Settings`}
                <SettingsIcon />
              </button>
              <button type="button" onClick={() => settings("about")}>
                {gt`About and help`}
                <CircleHelpIcon />
              </button>
              {signOut && (
                <button
                  data-pac-account-sign-out=""
                  type="button"
                  className="text-destructive"
                  onClick={() => setPanel("signout")}
                >
                  {gt`Sign out`}
                  <LogOutIcon />
                </button>
              )}
            </>
          )}
        </div>
      </Panel>
    </Popover.Root>
  );
}
