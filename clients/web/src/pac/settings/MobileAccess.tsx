import { AuthAccessReadScope, type EnvironmentId } from "@t3tools/contracts";
import type { PacAccountDevice } from "@t3tools/pac-bridge";
import {
  MOBILE_ACCESS,
  type PacLinkedDevice,
  type PacMobileAccess,
  type PacMobileAction,
  type PacMobileDevice,
} from "@t3tools/pac-contracts";
import * as Schema from "effect/Schema";
import { useGT, useLocale } from "gt-react";
import { useEffect, useState } from "react";
import { toDesktopClientSessionRecord } from "~/components/settings/ConnectionsSettings.logic";
import { Input } from "~/components/ui/input";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { authEnvironment } from "~/state/auth";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope, useEnvironmentScopeDenied } from "~/state/session";
import { isPacApiError, type PacApi } from "../api";
import android from "../onboarding/devices/android.svg";
import ipad from "../onboarding/devices/ipad.svg";
import iphone from "../onboarding/devices/iphone.svg";
import { clientDisplayLabel } from "../product";
import { usePacAccount } from "../shell/accountBridge";
import { isMobileConnection } from "../workspace/computerLink.logic";
import type { BoardDevice } from "./ConnectionBoard";
import { DEVICE_RECHECK_MS, recentDeviceRead } from "./recentDeviceRead";
import { CollapsibleSettingsBlock, PillButton, SettingsLine, SettingsNote } from "./ui";

type Reading = {
  api: PacApi;
  generation: number;
  result: PacMobileAccess | "legacy" | "failed" | "denied";
};

// Share a bounded in-flight read across fast board remounts, scoped to the authenticated lease.
const mobileRead = recentDeviceRead(
  (api: PacApi) =>
    api.get<PacMobileAccess>(MOBILE_ACCESS.list, { signal: AbortSignal.timeout(12000) }),
  2000,
);

/** Keep session data out of the persisted PAC cache and drop it on every connection change. */
function useMobileAccess(api: PacApi | null, environmentId: EnvironmentId | null) {
  const [reading, setReading] = useState<Reading | null>(null);
  const [generation, setGeneration] = useState(0);
  const reload = () => {
    if (api) mobileRead.invalidate(api);
    setGeneration((v) => v + 1);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follow authenticated connections only while the board is visible.
  useEffect(() => {
    if (!api) return;
    let stopped = false;
    let timer: number | undefined;
    let pending = false;
    const read = async () => {
      if (pending || stopped || document.hidden) return;
      window.clearTimeout(timer);
      pending = true;
      let result: Reading["result"];
      try {
        const data = await mobileRead.read(api);
        result = Array.isArray(data?.devices) ? data : "legacy";
      } catch (error) {
        const status = isPacApiError(error) ? error.status : null;
        result = status === 404 ? "legacy" : status === 403 ? "denied" : "failed";
      }
      pending = false;
      if (stopped) return;
      setReading({ api, result, generation });
      if (result !== "legacy" && result !== "denied")
        timer = window.setTimeout(read, DEVICE_RECHECK_MS);
    };
    void read();
    document.addEventListener("visibilitychange", read);
    return () => {
      window.clearTimeout(timer);
      stopped = true;
      document.removeEventListener("visibilitychange", read);
    };
  }, [api, generation]);
  const result = reading?.api === api ? reading.result : null;
  const canRead = useEnvironmentScope(environmentId, AuthAccessReadScope);
  const denied = useEnvironmentScopeDenied(environmentId, AuthAccessReadScope);
  const legacy = useEnvironmentQuery(
    result === "legacy" && environmentId && canRead
      ? authEnvironment.accessChanges({ environmentId, input: null })
      : null,
  );
  const devices: PacMobileDevice[] = [];
  if (result === "legacy" && canRead && legacy.data?.type === "snapshot") {
    for (const client of legacy.data.payload.clientSessions) {
      const session = toDesktopClientSessionRecord(client);
      // oxlint-disable-next-line t3code/no-rpc-permission-bypass -- the session record names its device client, no RPC here.
      const { deviceType, label, os } = session.client;
      if (deviceType !== "mobile" && deviceType !== "tablet") continue;
      devices.push({
        key: session.sessionId,
        sessionIds: [session.sessionId],
        deviceId: null,
        name: label ?? null,
        os: os ?? null,
        kind: deviceType === "tablet" ? "tablet" : "phone",
        connected: session.connected,
        current: session.current,
        firstAuthorizedAt: session.issuedAt,
        firstConnectedAt: null,
        lastConnectedAt: session.lastConnectedAt,
      });
    }
  }
  const data = !denied && typeof result === "object" ? result : null;
  return {
    devices: data?.devices ?? devices,
    forgottenDeviceIds: data?.forgottenDeviceIds ?? [],
    showUnverified: !!data,
    denied: !!api && (denied || result === "denied"),
    loading: !!api && (!result || (result === "legacy" && legacy.isPending)),
    reload: result === "legacy" && legacy.error ? legacy.refresh : reload,
    failed: (result === "failed" || !!legacy.error) && generation === reading?.generation,
    canManage: data?.canManage === true,
  };
}

type Manage = (action: PacMobileAction, device: PacMobileDevice) => Promise<void>;
const Nicknames = Schema.Record(Schema.String, Schema.String);

// Session keys come from the server. Sorting by live status must never swap names.
function mobileNameSuffixes(entries: readonly { device: PacMobileDevice; label: string }[]) {
  const groups = new Map<string, string[]>();
  for (const { label, device } of entries) {
    const keys = groups.get(label);
    if (keys) keys.push(device.key);
    else groups.set(label, [device.key]);
  }
  const suffixes = new Map<string, string>();
  for (const keys of groups.values()) {
    if (keys.length < 2) continue;
    let width = 4;
    while (
      keys.some((key) => key.length > width) &&
      new Set(keys.map((key) => key.slice(-width))).size !== keys.length
    )
      width++;
    for (const key of keys) suffixes.set(key, " · " + key.slice(-width));
  }
  return suffixes;
}

function MobileActions({ device, manage }: { device: PacMobileDevice; manage: Manage }) {
  const gt = useGT();
  const [confirm, setConfirm] = useState<PacMobileAction | null>(null);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const revokesAccess = device.revokeMode === "login" || device.revokeMode === "device";
  const labels = {
    forget: gt`Remove record`,
    revoke: revokesAccess ? gt`Revoke access` : gt`End sessions`,
    disconnect: gt`Disconnect`,
  };
  const revokePrompt =
    device.revokeMode === "login"
      ? gt`Revoke access and end the listed sessions on this cloud computer? This device must sign in to PAC again to reconnect.`
      : device.revokeMode === "device"
        ? device.sessionIds.length
          ? gt`Remove trust and end all listed sessions for this device? It must pair again to reconnect.`
          : gt`Remove trust for this device? It must pair again to reconnect.`
        : gt`End the listed sessions on this cloud computer? This device can sign in again. Older apps may reconnect automatically.`;
  const run = async (action: PacMobileAction) => {
    setPending(true);
    setFailed(false);
    try {
      await manage(action, device);
      setConfirm(null);
    } catch {
      setFailed(true);
    }
    setPending(false);
  };
  const choose = (action: PacMobileAction) => (
    <PillButton
      tone={action === "disconnect" ? "ghost" : "danger"}
      onClick={() => setConfirm(action)}
    >
      {labels[action]}
    </PillButton>
  );
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {confirm ? (
        <>
          <p className="w-full text-sm text-muted-foreground">
            {confirm === "disconnect"
              ? gt`Access stays enabled. The device may reconnect automatically.`
              : confirm === "forget"
                ? gt`Remove this device from connection history?`
                : revokePrompt}
          </p>
          {failed && (
            <p
              role="alert"
              className="w-full text-sm text-destructive"
            >{gt`Could not update this device. Try again.`}</p>
          )}
          <PillButton
            disabled={pending}
            onClick={() => {
              setConfirm(null);
              setFailed(false);
            }}
          >
            {(gt`Cancel`)}
          </PillButton>
          <PillButton
            tone={confirm === "disconnect" ? "primary" : "danger"}
            disabled={pending}
            onClick={() => void run(confirm)}
          >
            {labels[confirm]}
          </PillButton>
        </>
      ) : device.sessionIds.length || device.trusted ? (
        <>
          {device.connected && choose("disconnect")}
          {choose("revoke")}
        </>
      ) : (
        choose("forget")
      )}
    </div>
  );
}

function MobileDetails({
  device,
  status,
  manage,
  nickname,
  saveNickname,
}: {
  device: PacMobileDevice;
  status: string;
  manage: Manage | null;
  nickname: string;
  saveNickname: (name: string) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const [draft, setDraft] = useState<string | null>(null);
  const nicknameLabel = gt`Nickname on this device`;
  return (
    <div className="grid gap-2">
      <SettingsLine title={gt`Status`} control={device.current ? gt`This device` : status} />
      <SettingsLine
        title={nicknameLabel}
        description={nickname && clientDisplayLabel(device.name)}
        control={
          <form
            className="flex max-w-full items-center gap-1"
            onSubmit={(event) => {
              event.preventDefault();
              if (draft !== null) saveNickname(draft.trim());
              setDraft(null);
            }}
          >
            <Input
              aria-label={nicknameLabel}
              className="min-w-0 flex-1"
              maxLength={40}
              value={draft ?? nickname}
              placeholder={clientDisplayLabel(device.name) ?? undefined}
              onChange={(event) => setDraft(event.target.value)}
            />
            {draft !== null && draft.trim() !== nickname && (
              <PillButton tone="primary" type="submit">{gt`Save`}</PillButton>
            )}
          </form>
        }
      />
      {device.os && <SettingsLine title={gt`Operating system`} control={device.os} />}
      {device.firstConnectedAt && (
        <SettingsLine
          title={gt`First recorded connection`}
          control={new Date(device.firstConnectedAt).toLocaleString(locale, {
            dateStyle: "medium",
            timeStyle: "short",
          })}
        />
      )}
      {device.lastConnectedAt && (
        <SettingsLine
          title={gt`Last connected`}
          control={new Date(device.lastConnectedAt).toLocaleString(locale, {
            dateStyle: "medium",
            timeStyle: "short",
          })}
        />
      )}
      {!device.lastConnectedAt && device.firstAuthorizedAt && (
        <SettingsLine
          title={gt`Authorized on`}
          control={new Date(device.firstAuthorizedAt).toLocaleString(locale, {
            dateStyle: "medium",
            timeStyle: "short",
          })}
        />
      )}
      {device.sessionIds.length > 0 && (
        <SettingsLine title={gt`Authorized sessions`} control={device.sessionIds.length} />
      )}
      {manage &&
        !device.current &&
        (device.sessionIds.length > 0 || device.revokeMode === "device") && (
          <MobileActions
            key={JSON.stringify([
              device.revokeMode,
              device.trusted,
              device.firstAuthorizedAt,
              device.connected,
              device.sessionIds,
            ])}
            device={device}
            manage={manage}
          />
        )}
    </div>
  );
}

export function useMobileBoard(input: {
  api: PacApi | null;
  environmentId: EnvironmentId | null;
  peers: readonly PacAccountDevice[];
  links: readonly PacLinkedDevice[];
}) {
  const gt = useGT();
  const locale = useLocale();
  const { api, environmentId, peers, links } = input;
  const {
    devices,
    forgottenDeviceIds,
    showUnverified,
    failed,
    denied,
    loading,
    reload,
    canManage,
  } = useMobileAccess(api, environmentId);
  const user = usePacAccount();
  const [nicknames, setNicknames] = useLocalStorage(
    `pac:mobile-nicknames:v1:${user?.id ?? "local"}:${environmentId}`,
    {},
    Nicknames,
  );
  const rename = (key: string, value: string) =>
    setNicknames((previous) => {
      const next = { ...previous };
      if (value) next[key] = value;
      else delete next[key];
      return next;
    });
  const manage: Manage | null =
    canManage && api
      ? async (action, device) => {
          const apply = async () => {
            await api.post(
              MOBILE_ACCESS.manage,
              {
                action,
                key: device.key,
                sessionIds: device.sessionIds,
                ...(action === "revoke" && { revokeMode: device.revokeMode ?? "sessions" }),
                ...(action === "revoke" &&
                  device.trusted && { trustedSince: device.firstAuthorizedAt }),
              },
              { signal: AbortSignal.timeout(15000) },
            );
            if (action === "forget" && nicknames[device.key]) rename(device.key, "");
          };
          await apply().finally(() => reload());
        }
      : null;
  const cards: BoardDevice[] = [];
  const history = [];
  const known = new Set([...forgottenDeviceIds, ...devices.map((d) => d.deviceId)]);
  const account = new Map(
    peers.filter((p) => p.deviceId && isMobileConnection(p)).map((p) => [p.deviceId, p]),
  );
  // A registered node alone does not prove that this phone can access the computer.
  const unverified = new Map<string, string>();
  for (const link of showUnverified ? links : []) {
    const peer = account.get(link.id);
    if (known.has(link.id) || (!isMobileConnection(link) && !peer)) continue;
    unverified.set(link.id, peer?.name || link.name || gt`Phone`);
  }
  const labeled = devices.map((device) => ({
    device,
    label:
      nicknames[device.key] ||
      clientDisplayLabel(device.name) ||
      (device.deviceId && account.get(device.deviceId)?.name) ||
      (device.kind === "tablet" ? gt`Tablet` : gt`Phone`),
  }));
  const suffixes = mobileNameSuffixes(labeled);
  for (const { device, label } of labeled) {
    const peer = device.deviceId ? account.get(device.deviceId) : null;
    const tablet = device.kind === "tablet";
    const isAndroid = device.os?.toLowerCase() === "android";
    const suffix = suffixes.get(device.key) ?? "";
    const name = label + suffix;
    const art = tablet ? ipad : isAndroid ? android : iphone;
    const key = "mobile:" + environmentId + ":" + device.key;
    if (!device.trusted && !device.sessionIds.length) {
      history.push(
        <div
          key={key}
          role="group"
          aria-label={name}
          data-pac-settings-row=""
          className="border-b border-border py-3 last:border-0"
        >
          <SettingsLine
            leading={<img src={art} alt="" className="h-12" />}
            title={name}
            description={
              device.lastConnectedAt
                ? gt`Last connected ${{ date: new Date(device.lastConnectedAt).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" }) }}`
                : null
            }
            control={gt({ context: "Mobile device access" })`Expired`}
          />
          {manage && <MobileActions device={device} manage={manage} />}
        </div>,
      );
      continue;
    }
    const status = device.connected
      ? gt`Connected`
      : peer?.online === false
        ? gt`Offline`
        : gt`Authorized`;
    cards.push({
      key,
      name,
      ...(suffix && { nameSuffix: suffix }),
      kind: device.kind,
      cloudOnly: true,
      connected: device.connected,
      connectionLabel: status,
      mobileArt: art,
      authorized: peer?.online !== false,
      details: (
        <MobileDetails
          key={key}
          device={device}
          status={status}
          manage={manage}
          nickname={nicknames[device.key] ?? ""}
          saveNickname={(value) => rename(device.key, value)}
        />
      ),
    });
  }
  const notice = denied ? (
    <SettingsNote>{gt`You don’t have permission to view mobile devices.`}</SettingsNote>
  ) : failed ? (
    <SettingsNote>
      {gt`Could not check mobile devices.`}{" "}
      <PillButton tone="ghost" onClick={reload}>{gt`Retry`}</PillButton>
    </SettingsNote>
  ) : null;
  const unverifiedList = unverified.size ? (
    <CollapsibleSettingsBlock title={gt`Connection unverified` + " (" + unverified.size + ")"}>
      {Array.from(unverified, ([id, name]) => (
        <SettingsLine key={id} title={name} />
      ))}
    </CollapsibleSettingsBlock>
  ) : null;
  return { cards, history, notice, loading, unverifiedList };
}
