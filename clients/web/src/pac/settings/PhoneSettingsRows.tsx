import { useGT } from "gt-react";
import { ChevronRightIcon, LogOutIcon, type LucideIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useSettingsSearchTarget } from "~/components/settings/settingsLayout";

import { Dialog, DialogDescription, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { cn } from "~/lib/utils";
import { pacBridge } from "../account/pacAccountStore";
import { isPacWeb } from "../product";
import { ThemeLogo } from "../shell/ThemeLogo";
import { signOutWebComputer } from "../web/browserSession";
import { InlineError } from "./ui";

export function SettingsGroup(props: { readonly title?: string; readonly children: ReactNode }) {
  return (
    <section data-phone-setting-group="">
      {props.title && <h2>{props.title}</h2>}
      <div>{props.children}</div>
    </section>
  );
}

export function PhoneSettingsLogo() {
  return (
    <span className="grid size-[84px] place-items-center rounded-3xl bg-black text-white">
      <ThemeLogo threeD={false} className="h-6 w-15" />
    </span>
  );
}

export function SettingsIdentity(props: {
  readonly picture: ReactNode;
  readonly title: string;
  readonly subtitle: string;
}) {
  return (
    <header
      data-phone-settings-identity=""
      className="mb-4 flex min-w-0 flex-col items-center text-center wrap-anywhere"
    >
      {props.picture}
      <strong className="mt-5 text-2xl leading-8 font-semibold">{props.title}</strong>
      <span className="mt-2 text-pac-md leading-5 text-muted-foreground">{props.subtitle}</span>
    </header>
  );
}

export function SettingsTile({
  icon: Icon,
  tone,
}: {
  readonly icon: LucideIcon;
  readonly tone:
    | "blue"
    | "cloud"
    | "gray"
    | "teal"
    | "red"
    | "graphite"
    | "agent"
    | "violet"
    | "orange"
    | "pink"
    | "green";
}) {
  return (
    <span aria-hidden data-phone-setting-tile={tone}>
      <Icon size={20} strokeWidth={1.7} />
    </span>
  );
}

export function SettingsLink(props: {
  readonly id?: string;
  readonly icon?: ReactNode;
  readonly label: string;
  readonly value?: ReactNode;
  readonly onClick: () => void;
  readonly section?: string;
  readonly current?: boolean | undefined;
  readonly danger?: boolean;
}) {
  const target = useSettingsSearchTarget<HTMLButtonElement>(props.id);
  return (
    <button
      type="button"
      id={props.id}
      ref={target}
      data-phone-setting-row=""
      data-icon={props.icon ? "" : undefined}
      data-settings-section={props.section}
      aria-current={props.current ? "page" : undefined}
      className={cn("active:bg-foreground/5", props.danger && "text-destructive")}
      onClick={props.onClick}
    >
      {props.icon}
      <span className="min-w-0 flex-1 text-start wrap-anywhere">{props.label}</span>
      {props.value ? <span data-phone-setting-value="">{props.value}</span> : null}
      <ChevronRightIcon
        size={15}
        aria-hidden
        strokeWidth={1.7}
        className="shrink-0 text-muted-foreground/70"
      />
    </button>
  );
}

export function PhoneSignOut({ row = false }: { readonly row?: boolean }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>();
  const bridge = pacBridge();
  const web = isPacWeb();
  if (!bridge && !web) return null;
  const ask = () => {
    setError(null);
    setOpen(true);
  };
  const signOut = async () => {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      if (web) await signOutWebComputer();
      else await bridge?.signOut();
      setOpen(false);
    } catch (cause) {
      setError(cause);
    }
    setPending(false);
  };
  return (
    <>
      {row ? (
        <SettingsLink
          danger
          icon={<SettingsTile icon={LogOutIcon} tone="red" />}
          label={gt`Sign out`}
          onClick={ask}
        />
      ) : (
        <button type="button" data-phone-setting-signout="" onClick={ask}>{gt`Sign out`}</button>
      )}
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!pending) setOpen(next);
        }}
      >
        <DialogPopup
          data-phone-setting-confirm=""
          showCloseButton={false}
          bottomStickOnMobile={false}
        >
          <DialogTitle>{gt`Sign out of this device?`}</DialogTitle>
          <DialogDescription>
            {gt`This device will disconnect. Work on your cloud computer will keep running.`}
          </DialogDescription>
          <InlineError error={error} />
          <div className="flex gap-2.5">
            <button
              type="button"
              disabled={pending}
              onClick={() => setOpen(false)}
            >{gt`Cancel`}</button>
            <button
              type="button"
              disabled={pending}
              onClick={() => void signOut()}
            >{gt`Sign out`}</button>
          </div>
        </DialogPopup>
      </Dialog>
    </>
  );
}
