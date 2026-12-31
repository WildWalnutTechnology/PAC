
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";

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
  const phone = usePacCompact();

  return <DevicePage phone={phone} />;
}

function DevicePage({ phone }: { phone: boolean }) {
  const gt = useGT();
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
            on that computer.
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
              <T>Download PAC</T>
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
                ? gt`PAC restarts. Local Agent sessions and terminals stop. Your cloud computers keep running.`
                : gt`PAC restarts and runs an Agent on this device. Its tools and skills are separate from your cloud computer.`}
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
              <T>Restart PAC</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </SettingsBlock>
  );
}
