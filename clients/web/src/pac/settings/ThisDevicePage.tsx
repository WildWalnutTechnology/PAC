import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ImagesIcon, MicIcon, MonitorIcon, SmartphoneIcon, WifiIcon } from "lucide-react";
import { useState } from "react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { Switch } from "~/components/ui/switch";
import { ensureLocalApi } from "~/localApi";
import { isLocalEnvironmentDisabled } from "~/localEnvironment";

import { PAC_WEBSITE_URL } from "../website";
import { pacBridge, usePacSnapshot } from "../account/pacAccountStore";
import { pacPagePath } from "../pages.logic";
import { usePacCompact } from "../shell/pacPhone";
import { usePacApi, usePacComputer } from "../usePacApi";
import { findLocalLinkedDevice, localDeviceIdentity } from "../workspace/computerLink.logic";
import { ThisDeviceCard, ThisDeviceSignInCard } from "./DeviceNetworkBlocks";
import { cloudReachFor } from "./hardwareDevices.logic";
import type { PacSettingsPageProps } from "./index";
import { useBridgeComputer } from "./useBridgeComputer";
import { deviceLinkStore, useVerifiedDeviceLinks } from "./useVerifiedDeviceLinks";
import { SettingsGroup, SettingsIdentity, SettingsLink, SettingsTile } from "./PhoneSettingsRows";
import {
  PillButton,
  InlineError,
  ScopeTag,
  SettingsBlock,
  SettingsLine,
  InfoCallout,
  SettingsPageBody,
} from "./ui";

/**
 * PAC App · 这台设备: what this device lets cloud computers do (control, screen, start at boot)
 * and whether it also runs an Agent of its own. These follow the device, not a cloud computer.
 */
export default function ThisDevicePage(_props: PacSettingsPageProps) {
  const gt = useGT();
  const phone = usePacCompact();
  const [settingsError, setSettingsError] = useState<unknown>(null);
  const navigate = useNavigate();
  const { computer } = usePacComputer();
  const snapshot = usePacSnapshot();
  const mobile = window.__pacFormFactor !== undefined;
  const node = !mobile && snapshot?.account.status === "signed-in" ? snapshot.deviceNode : null;
  const cloud = computer?.isLocal ? null : computer;
  const computerId = useBridgeComputer()?.id ?? null;
  const api = usePacApi();
  const verified = useVerifiedDeviceLinks(
    (node || phone) && cloud?.status === "online" ? api : null,
  );
  const links = verified?.available ? verified.devices : [];
  const local = findLocalLinkedDevice(links, localDeviceIdentity(node));
  const pending =
    !snapshot ||
    snapshot.account.status === "restoring" ||
    snapshot.account.status === "signing-in";
  if (phone && window.__pacFormFactor === "phone") {
    const openDevices = () => void navigate({ to: pacPagePath("settings", "hardware") });
    const settings = window.desktopBridge?.openSystemSettings;
    // On iOS this bridge call opens PAC's app permissions together, regardless of the desktop pane.
    const openSettings = async () => {
      setSettingsError(null);
      try {
        if (!(await settings?.("screen-recording")))
          setSettingsError(gt`Open Settings on this device to manage PAC permissions.`);
      } catch (error) {
        setSettingsError(error);
      }
    };
    return (
      <SettingsPageBody title={gt`This device`}>
        <SettingsIdentity
          title="iPhone"
          subtitle={gt`Current device`}
          picture={
            <span
              data-phone-setting-device=""
              className="grid size-[82px] place-items-center rounded-full text-white"
            >
              <SmartphoneIcon size={40} />
            </span>
          }
        />
        {settings && (
          <SettingsGroup title={gt`Local access`}>
            <SettingsLink
              label={gt`Photos`}
              icon={<SettingsTile icon={ImagesIcon} tone="pink" />}
              onClick={() => void openSettings()}
            />
            <SettingsLink
              label={gt`Microphone`}
              icon={<SettingsTile icon={MicIcon} tone="red" />}
              onClick={() => void openSettings()}
            />
            <SettingsLink
              label={gt`Local network`}
              icon={<SettingsTile icon={WifiIcon} tone="blue" />}
              onClick={() => void openSettings()}
            />
          </SettingsGroup>
        )}
        <InlineError error={settingsError} />
        <p className="px-3 text-sm text-muted-foreground">{gt`Manage access to this iPhone in Settings.`}</p>
        <SettingsGroup title={gt`Other devices`}>
          {links.length ? (
            links.map((link) => (
              <SettingsLink
                key={link.id}
                icon={<MonitorIcon size={22} />}
                label={link.name || link.hostname || link.slug}
                value={link.online ? gt`Online` : gt`Offline`}
                onClick={openDevices}
              />
            ))
          ) : (
            <SettingsLink
              label={gt`Manage devices`}
              icon={<MonitorIcon size={22} />}
              onClick={openDevices}
            />
          )}
        </SettingsGroup>
      </SettingsPageBody>
    );
  }
  return (
    <SettingsPageBody
      title={gt({
        context: "PAC settings section: what this device lets cloud computers do",
      })`This device`}
      tag={<ScopeTag scope="client" computer={computer} />}
    >
      {mobile ? (
        <InfoCallout>
          <T>
            Manage other devices here. To share a computer's screen or run a local Agent, open PAC
            App on that computer.
          </T>
        </InfoCallout>
      ) : node !== null ? (
        <ThisDeviceCard
          node={node}
          onReconnected={cloud?.status === "online" && api ? deviceLinkStore(api).retry : undefined}
          reach={local ? cloudReachFor(links, [], local.id) : null}
          computerName={cloud?.label ?? null}
          computerId={computerId}
        />
      ) : pacBridge() && pending ? (
        <SettingsLine title={gt`Reading account…`} control={<Spinner size="sm" />} />
      ) : pacBridge() !== null ? (
        <ThisDeviceSignInCard />
      ) : (
        <InfoCallout
          action={
            <PillButton
              onClick={() =>
                void ensureLocalApi().shell.openExternal(`${PAC_WEBSITE_URL}/download`)
              }
            >
              <T>Download PAC App</T>
            </PillButton>
          }
        >
          <T>
            Use the PAC desktop app on this device to manage screen sharing, remote control and
            startup.
          </T>
        </InfoCallout>
      )}
      {!mobile ? <LocalAgentBlock /> : null}
      <SettingsBlock
        title={gt`Other devices`}
        action={computer ? <ScopeTag scope="computer" computer={computer} /> : null}
      >
        <SettingsLine
          title={gt`Devices for Agents`}
          description={computer ? null : gt`Choose a computer to see its devices.`}
          control={
            <PillButton onClick={() => void navigate({ to: pacPagePath("settings", "hardware") })}>
              <T>Manage devices</T>
            </PillButton>
          }
        />
      </SettingsBlock>
    </SettingsPageBody>
  );
}

/**
 * 「本机也作为一台电脑」: upstream's local environment switch (desktop bridge). The App restarts to
 * apply it, so it asks first. Only in the desktop App.
 */
function LocalAgentBlock() {
  const gt = useGT();
  const setEnabled = window.desktopBridge?.setLocalEnvironmentEnabled;
  const [enabled] = useState(() => Boolean(setEnabled && !isLocalEnvironmentDisabled()));
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!setEnabled) return null;
  const apply = async () => {
    setBusy(true);
    setError(null);
    try {
      await setEnabled(!enabled);
      setConfirming(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : gt`Couldn't change this setting.`);
    }
    setBusy(false);
  };
  return (
    <SettingsBlock title={gt`Local Agent`}>
      <SettingsLine
        title={gt`Also run a local Agent on this device`}
        description={
          enabled
            ? gt`On. This device also runs an Agent of its own and shows up in the workspace beside your cloud computers.`
            : gt`Off. Cloud Agents can only use this device if you grant access.`
        }
        control={
          <Switch
            size="pac"
            checked={enabled}
            disabled={busy}
            onCheckedChange={() => {
              setError(null);
              setConfirming(true);
            }}
            aria-label={gt`Also run a local Agent on this device`}
          />
        }
      />
      <AlertDialog open={confirming} onOpenChange={(open) => !busy && setConfirming(open)}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {enabled
                ? gt`Stop the local Agent on this device?`
                : gt`Run a local Agent on this device?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {enabled
                ? gt`PAC App restarts. Local Agent sessions and terminals stop. Your cloud computers keep running.`
                : gt`PAC App restarts and runs an Agent on this device. Its tools and skills are separate from your cloud computer.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="px-6">
            <InlineError error={error} />
          </div>
          <AlertDialogFooter>
            <AlertDialogClose disabled={busy} render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant={enabled ? "destructive" : "default"}
              disabled={busy}
              onClick={() => void apply()}
            >
              {busy ? <Spinner size="sm" /> : null}
              <T>Restart PAC App</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </SettingsBlock>
  );
}
