import { useGT } from "gt-react";
import {
  CameraIcon,
  CheckIcon,
  FolderIcon,
  KeyboardIcon,
  MicIcon,
  MonitorIcon,
  NetworkIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { Switch } from "~/components/ui/switch";

import { mainProcessErrorText } from "../../connection/computerSync.logic";
import { OnboardingFrame } from "../OnboardingFrame";
import { PacPillButton, usePacKeys } from "../PacBackdrop";
import type { OnboardingStepProps } from "./types";

interface LocalPermissions {
  /** 「允许云电脑控制这台设备」 as this device holds it; null without the PAC account bridge. */
  readonly cloudControl: { readonly enabled: boolean; readonly chosen: boolean } | null;
  readonly fullDiskAccess: boolean;
  readonly screenRecording: boolean | null;
  readonly accessibility: boolean | null;
}

async function readPermissions(): Promise<LocalPermissions | null> {
  const bridge = window.desktopBridge;
  if (!bridge) return null;
  const [fullDiskAccess, snapShot, pac] = await Promise.all([
    bridge.checkSystemPermission("full-disk-access").catch(() => false),
    bridge.getSnapShotState().catch(() => null),
    bridge.pac?.getSnapshot().catch(() => null) ?? null,
  ]);
  return {
    cloudControl: pac?.deviceNode.cloudControl ?? null,
    fullDiskAccess,
    screenRecording: snapShot?.macPermissions?.screenRecording ?? null,
    accessibility: snapShot?.macPermissions?.accessibility ?? null,
  };
}

/**
 * 本地控制授权 through what the desktop App can really do: let the cloud computer's Agent work
 * on this device over SSH (the device node’s switch, changed only by an explicit choice), and the macOS permissions it can check and open. The browser row and the "ask before
 * deleting or paying" switch have no backing feature yet.
 */
export function LocalControlStep(props: OnboardingStepProps) {
  return typeof window !== "undefined" && window.__pacFormFactor ? (
    <MobilePermissions {...props} />
  ) : (
    <ComputerPermissions {...props} />
  );
}

/** iOS prompts at the point of use. Advancing records that the step was read, never a grant. */
function MobilePermissions(props: OnboardingStepProps) {
  const gt = useGT();
  const next = () => void props.complete("done");
  const rows = [
    { Icon: MicIcon, label: gt`Microphone`, detail: gt`Dictate messages in a conversation.` },
    {
      Icon: CameraIcon,
      label: gt`Camera and photos`,
      detail: gt`Attach a photo or take a new one.`,
    },
    {
      Icon: FolderIcon,
      label: gt({ context: "PAC phone tab: files" })`Files`,
      detail: gt`Choose which files to upload or save on this device.`,
    },
  ];
  usePacKeys([
    { key: "Enter", run: next, disabled: props.busy },
    { key: "ArrowLeft", run: () => props.back?.(), disabled: props.busy || props.back === null },
  ]);
  return (
    <OnboardingFrame
      scrollBody
      back={props.busy ? null : props.back}
      title={gt`Access on this device`}
      subtitle={gt`You can choose what to share when you use each feature.`}
      actions={
        <PacPillButton
          variant="primary"
          disabled={props.busy}
          onClick={next}
        >{gt`Next step`}</PacPillButton>
      }
    >
      <ul className="divide-y divide-pac-fg/10">
        {rows.map(({ Icon, label, detail }) => (
          <li key={label} className="flex items-center gap-3 py-3">
            <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-pac-fg/5">
              <Icon size={18} />
            </span>
            <div>
              <h3 className="text-sm font-semibold">{label}</h3>
              <p className="mt-1 text-xs leading-5 text-pac-muted">{detail}</p>
            </div>
          </li>
        ))}
      </ul>
    </OnboardingFrame>
  );
}

function ComputerPermissions(props: OnboardingStepProps) {
  const gt = useGT();
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge;
  const isMac = bridge?.getClientPlatform() === "darwin";
  const [permissions, setPermissions] = useState<LocalPermissions | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [controlError, setControlError] = useState<{ off: boolean; detail: string } | null>(null);
  const busy = saving || props.busy;
  const [allowChoice, setAllowChoice] = useState<boolean | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads macOS permissions, and again when the person comes back from System Settings
  useEffect(() => {
    let cancelled = false;
    const refresh = () =>
      void readPermissions().then((next) => {
        if (!cancelled) setPermissions(next);
      });
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", refresh);
    };
  }, []);

  // Preserve an existing choice. An unanswered switch stays off even on Enter.
  const cloudControl = permissions?.cloudControl ?? null;
  const allow = allowChoice ?? (cloudControl?.chosen ? cloudControl.enabled : false);

  const rows: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly purpose: string;
    readonly permission?: string;
    readonly icon: typeof MonitorIcon;
    readonly granted: boolean | null;
    readonly toggle?: () => void;
    readonly open?: () => void;
  }> =
    bridge && permissions
      ? [
          ...(cloudControl === null
            ? []
            : [
                {
                  id: "cloud-control",
                  name: gt`Cloud computer control`,
                  purpose: gt`Your cloud computer's Agent works on this device over SSH; tools and skills stay in the cloud`,
                  icon: NetworkIcon,
                  granted: allow,
                  toggle: () => {
                    setAllowChoice(!allow);
                  },
                },
              ]),
          ...(isMac
            ? [
                {
                  id: "files",
                  icon: FolderIcon,
                  name: gt({ context: "PAC local permission: read and write files" })`Files`,
                  purpose: gt`Read and write files outside the project folder`,
                  permission: gt`Full Disk Access`,
                  granted: permissions.fullDiskAccess,
                  open: () => void bridge.openSystemSettings("full-disk-access"),
                },
                {
                  id: "screen",
                  icon: MonitorIcon,
                  name: gt`Screen recording`,
                  purpose: gt`Screenshots of this Mac`,
                  permission: gt`Screen & System Audio Recording`,
                  granted: permissions.screenRecording,
                  open: () => void bridge.setupSnapShot("allow-screen-recording"),
                },
                {
                  id: "accessibility",
                  icon: KeyboardIcon,
                  name: gt`Keyboard and mouse`,
                  purpose: gt`Shortcuts and input on this Mac`,
                  permission: gt`Accessibility`,
                  granted: permissions.accessibility,
                  open: () => void bridge.setupSnapShot("allow-accessibility"),
                },
              ]
            : []),
        ]
      : [];

  const next = async () => {
    if (busy || (bridge && !permissions)) return;
    setSaving(true);
    setSaveError(false);
    try {
      if (
        bridge?.pac &&
        cloudControl &&
        allowChoice !== null &&
        (allow !== cloudControl.enabled || controlError?.off === false)
      ) {
        try {
          await bridge.pac.setCloudControl(allow);
        } catch (cause) {
          // A write can succeed locally before publication fails. Only say it is off after a
          // successful rollback. A failed revocation must remain visible and retryable.
          const off =
            allow &&
            !cloudControl.enabled &&
            (await bridge.pac.setCloudControl(false).then(
              (snapshot) => !snapshot.deviceNode.cloudControl.enabled,
              () => false,
            ));
          setControlError({ off, detail: mainProcessErrorText(cause) ?? "" });
          setAllowChoice(false);
          setSaving(false);
          return;
        }
      }
      setControlError(null);
      await props.complete("done");
    } catch {
      setSaveError(true);
    }
    setSaving(false);
  };
  usePacKeys([
    { key: "Enter", run: next, disabled: busy || (!!bridge && !permissions) },
    { key: "ArrowLeft", run: () => props.back?.(), disabled: busy || props.back === null },
  ]);

  return (
    <OnboardingFrame
      scrollBody
      back={busy ? null : props.back}
      title={isMac ? gt`Let Pac use this Mac` : gt`Let Pac use this computer`}
      subtitle={
        bridge
          ? gt`These permissions are optional. You can change them later in Settings.`
          : gt`Only available in the desktop app.`
      }
      actions={
        <PacPillButton
          variant="primary"
          disabled={busy || (!!bridge && !permissions)}
          onClick={next}
        >
          {gt`Next step`}
        </PacPillButton>
      }
    >
      {rows.length > 0 && (
        <ul aria-label={gt`Local control`} className="divide-y divide-pac-fg/10">
          {rows.map((row) => (
            <li
              key={row.id}
              className="grid grid-cols-[2rem_minmax(0,1fr)] items-start gap-x-3 gap-y-1 py-3 first:pt-1 sm:grid-cols-[2rem_minmax(0,1fr)_auto] sm:items-center"
            >
              <span
                aria-hidden
                className="grid size-8 place-items-center rounded-lg bg-pac-fg/5 text-pac-muted"
              >
                <row.icon size={17} />
              </span>
              <div>
                <h3 className="text-sm font-semibold text-pac-fg">{row.name}</h3>
                <p className="mt-0.5 text-xs leading-5 text-pac-muted">{row.purpose}</p>
              </div>
              <div className="col-start-2 sm:col-start-3 sm:justify-self-end">
                {row.toggle ? (
                  <Switch
                    aria-label={row.name}
                    checked={row.granted === true}
                    disabled={busy}
                    onCheckedChange={row.toggle}
                  />
                ) : row.granted ? (
                  <span className="inline-flex items-center gap-1.5 text-xs text-pac-muted">
                    <CheckIcon size={14} className="text-pac-ok" />
                    {gt`Allowed`}
                  </span>
                ) : row.open ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={row.open}
                    aria-label={[gt`Open System Settings →`, row.permission].join(" ")}
                    className="inline-flex min-h-7 items-center rounded-sm px-1 text-xs font-medium text-pac-muted backdrop-blur-sm hover:text-pac-fg focus-visible:outline-pac-focus disabled:opacity-40"
                  >
                    {gt`Open System Settings →`}
                  </button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
      {controlError !== null && (
        <p role="alert" className="mt-2 text-sm text-pac-bad-text">
          {controlError.off
            ? gt`Cloud computer control could not be turned on, so it is left off. You can continue and turn it on later in Settings.`
            : gt`Could not confirm the control setting. Check this device in Settings or try again.`}
          {controlError.detail && (
            <span className="mt-1 block text-pac-muted">{controlError.detail}</span>
          )}
        </p>
      )}
      {saveError && (
        <p role="alert" className="mt-2 text-sm text-pac-bad-text">
          {gt`This step could not be saved on the cloud computer. Check the connection and try again.`}
        </p>
      )}
    </OnboardingFrame>
  );
}
