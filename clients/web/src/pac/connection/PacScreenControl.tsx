import type { PacDeviceNode, PacScreenPermission } from "@t3tools/pac-bridge";
import { useGT } from "gt-react";
import { type ReactNode, useEffect, useState } from "react";

import { Button } from "~/components/ui/button";
import { Switch } from "~/components/ui/switch";

import { pacBridge } from "../account/pacAccountStore";
import { mainProcessErrorText } from "./computerSync.logic";
import { screenControlState } from "./screenControl.logic";

const PERMISSION_REFRESH_MS = 4_000;

interface RowProps {
  readonly title: string;
  readonly description?: string;
  readonly control?: ReactNode;
}

interface ActionProps {
  readonly label: string;
  readonly disabled: boolean;
  readonly onClick: () => void;
}

function OutlineAction({ label, disabled, onClick }: ActionProps) {
  return (
    <Button size="sm" variant="outline" disabled={disabled} onClick={onClick}>
      {label}
    </Button>
  );
}

/**
 * 「允许云电脑查看屏幕并操作键鼠」: the switch and, while it is on, the two macOS permissions, which
 * belong to Pac (not pac-node). `Row` and `renderAction` are the page's own row and button;
 * `showGrantedPermissions={false}` lists only what macOS still has to allow.
 */
export function ScreenControlRows({
  node,
  Row,
  renderAction = OutlineAction,
  showGrantedPermissions = true,
  compact = false,
}: {
  readonly node: PacDeviceNode;
  readonly Row: (props: RowProps) => ReactNode;
  readonly renderAction?: (props: ActionProps) => ReactNode;
  readonly showGrantedPermissions?: boolean;
  readonly compact?: boolean;
}) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{
    message: string;
    permission: PacScreenPermission | undefined;
  } | null>(null);
  const screen = node.screenControl;
  const granted =
    failure?.permission === "accessibility" ? screen.accessibility : screen.screenRecording;
  const error = failure?.permission && (!screen.enabled || granted) ? null : failure?.message;
  const localAgent = window.desktopBridge?.getLocalEnvironmentEnabled?.() === true;
  const state = screenControlState(node, localAgent);
  const waiting = screen.supported && screen.enabled && state !== "ready";
  const title = compact
    ? gt`Screen and keyboard`
    : localAgent
      ? gt`Let Agents see the screen and use the mouse and keyboard`
      : gt`Let cloud computers see the screen and use the mouse and keyboard`;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the main process: a permission changed in System Settings is not announced to the App
  useEffect(() => {
    if (!waiting) return;
    const read = () =>
      void pacBridge()
        ?.refreshScreenControl()
        .catch(() => undefined);
    read();
    const timer = window.setInterval(read, PERMISSION_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [waiting]);

  const run = (action: Promise<unknown> | undefined, permission?: PacScreenPermission) => {
    if (action === undefined) return;
    setBusy(true);
    setFailure(null);
    action
      .catch((cause: unknown) => {
        setFailure({
          message: mainProcessErrorText(cause) ?? gt`Couldn't change this setting.`,
          permission,
        });
      })
      .finally(() => setBusy(false));
  };

  const status =
    error ??
    {
      unsupported: gt`Screen control requires a supported version of PAC on Mac or Windows.`,
      off: gt`Off. Agents cannot see this screen or control the mouse and keyboard.`,
      "needs-cloud-control": gt`On, but cloud computers cannot reach this device: turn on the switch above first.`,
      checking: screen.windowsDesktop
        ? gt`On. Checking the Windows desktop…`
        : gt`On. Checking what macOS allows PAC…`,
      "needs-permission": screen.windowsDesktop
        ? gt`Sign in to Windows, unlock the desktop and open PAC.`
        : gt`On, but macOS has not allowed PAC yet. See below.`,
      ready: localAgent
        ? node.cloudControl.enabled
          ? gt`On for the Local Agent and connected cloud computers.`
          : gt`On for the Local Agent only. Cloud control is off.`
        : gt`On. The Agent of your cloud computers can take screenshots of this device and use its mouse and keyboard.`,
    }[state];

  const recovery = gt`If PAC is already on, remove the old PAC entry, click Allow again and enable the new entry.`;
  const permission = (
    key: PacScreenPermission,
    name: string,
    pane: string,
    granted: boolean | null,
  ) => {
    if (granted && !showGrantedPermissions) return null;
    const action =
      granted === false
        ? renderAction({
            label: gt({ context: "button that opens the macOS permission prompt" })`Allow…`,
            disabled: busy,
            onClick: () => run(pacBridge()?.requestScreenPermission(key), key),
          })
        : undefined;
    if (compact && granted === false) {
      return (
        <div
          role="group"
          aria-label={pane}
          className="flex min-h-10 items-center justify-between gap-3 text-pac-sm"
        >
          <span className="min-w-0 wrap-anywhere">{pane}</span>
          {action}
        </div>
      );
    }
    return (
      <Row
        title={name}
        description={
          granted === null
            ? gt`Checking what macOS allows PAC…`
            : granted
              ? gt`Allowed for PAC by macOS.`
              : gt`Not allowed yet. Click Allow, then turn on PAC in System Settings → Privacy & Security → ${{ pane }}.` +
                " " +
                recovery
        }
        control={action}
      />
    );
  };

  const needsAccess =
    compact &&
    !screen.windowsDesktop &&
    (screen.screenRecording === false || screen.accessibility === false);
  const permissions = screen.supported && screen.enabled && !screen.windowsDesktop && (
    <>
      {permission(
        "screen-recording",
        gt({ context: "macOS privacy permission" })`Screen Recording`,
        gt({ context: "macOS System Settings pane" })`Screen & System Audio Recording`,
        screen.screenRecording,
      )}
      {permission(
        "accessibility",
        gt({ context: "macOS privacy permission" })`Accessibility`,
        gt({ context: "macOS System Settings pane" })`Accessibility`,
        screen.accessibility,
      )}
    </>
  );

  return (
    <>
      <Row
        title={title}
        description={needsAccess && state === "needs-permission" && !error ? "" : status}
        control={
          <Switch
            checked={screen.enabled}
            disabled={busy || (!screen.supported && !screen.enabled) || node.state === "off"}
            onCheckedChange={(enabled) => run(pacBridge()?.setScreenControl(enabled))}
            aria-label={title}
          />
        }
      />
      {permissions && needsAccess ? (
        <div className="rounded-xl bg-foreground/5 px-3 pt-3 pb-2">
          <p className="mb-1 text-xs leading-5 text-muted-foreground">
            {gt`In System Settings → Privacy & Security, enable the following permissions for PAC.`}{" "}
            {recovery}
          </p>
          {permissions}
        </div>
      ) : (
        permissions
      )}
    </>
  );
}
