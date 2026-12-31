import { TouchLoading } from "../cache/PhoneLoading";
import {
  AuthAccessReadScope,
  type AuthClientSession,
  type EnvironmentId,
} from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { T, useGT, useMessages, useLocale } from "gt-react";
import { MonitorSmartphoneIcon } from "lucide-react";
import { useState } from "react";

import {
  sortDesktopClientSessions,
  toDesktopClientSessionRecord,
} from "~/components/settings/ConnectionsSettings.logic";
import { authEnvironment } from "~/state/auth";
import { useEnvironmentQuery } from "~/state/query";
import { readEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

import { clientDisplayLabel } from "../product";
import { InlineError, PillButton, SettingsLine, SettingsNote } from "./ui";

/** 已授权设备: the clients signed in to this computer (upstream's client sessions), revocable. */
export function PacAuthorizedDevices(props: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const locale = useLocale();
  const m = useMessages();
  const canRead = readEnvironmentScope(props.environmentId, AuthAccessReadScope);
  const changes = useEnvironmentQuery(
    canRead
      ? authEnvironment.accessChanges({ environmentId: props.environmentId, input: null })
      : null,
    m,
  );
  const revokeClient = useAtomCommand(authEnvironment.revokeClient, { reportFailure: false });
  const [revoking, setRevoking] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const event = changes.data;
  const sessions =
    event?.type === "snapshot"
      ? sortDesktopClientSessions(
          event.payload.clientSessions.map((session: AuthClientSession) =>
            toDesktopClientSessionRecord(session),
          ),
        )
      : [];

  if (!canRead) {
    return (
      <SettingsNote>
        <T>This connection may not read the computer's signed-in devices.</T>
      </SettingsNote>
    );
  }
  const revoke = async (sessionId: (typeof sessions)[number]["sessionId"]) => {
    setRevoking(sessionId);
    setError(null);
    const result = await revokeClient({ environmentId: props.environmentId, input: { sessionId } });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      setError(squashAtomCommandFailure(result));
    }
    setRevoking(null);
  };
  return (
    <>
      {changes.isPending && !event ? (
        <SettingsNote>
          <TouchLoading page />
        </SettingsNote>
      ) : null}
      {sessions.map((session) => {
        // oxlint-disable-next-line t3code/no-rpc-permission-bypass -- the session record names its device `client`; no RPC here.
        const { client: device } = session;
        const name =
          clientDisplayLabel(device.label) ??
          ([device.os, device.browser].filter(Boolean).join(" · ") || gt`Unknown device`);
        const last = session.lastConnectedAt ?? session.issuedAt;
        return (
          <SettingsLine
            key={session.sessionId}
            leading={<MonitorSmartphoneIcon className="size-4 shrink-0 text-muted-foreground" />}
            title={name}
            description={
              session.current
                ? null
                : session.connected
                  ? gt`Connected now`
                  : gt`Last used ${{ date: new Date(last).toLocaleDateString(locale) }}`
            }
            control={
              session.current ? (
                <span className="rounded-full border border-foreground/12 px-2 py-0.5 text-xs text-muted-foreground">
                  <T>Current</T>
                </span>
              ) : (
                <PillButton
                  tone="ghost"
                  disabled={revoking !== null}
                  onClick={() => void revoke(session.sessionId)}
                >
                  <T>Remove</T>
                </PillButton>
              )
            }
          />
        );
      })}
      {changes.data !== null && sessions.length === 0 ? (
        <SettingsNote>
          <T>No devices are signed in.</T>
        </SettingsNote>
      ) : null}
      <InlineError error={error ?? changes.error} />
    </>
  );
}
