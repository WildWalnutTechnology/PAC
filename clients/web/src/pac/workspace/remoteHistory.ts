import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import type { EnvironmentId } from "@t3tools/contracts";
import type { PacScreenMode } from "@t3tools/pac-contracts";
import * as Schema from "effect/Schema";

import { useLocalStorage, writeLocalStorageValue } from "~/hooks/useLocalStorage";
import { useEnvironmentSessionId } from "~/state/session";
import { pacBridge, usePacSnapshot } from "../account/pacAccountStore";

const History = Schema.Struct({
  favorites: Schema.Array(Schema.String),
  recent: Schema.Array(
    Schema.Struct({
      key: Schema.String,
      mode: Schema.Literals(["control", "view"]),
      at: Schema.Number,
    }),
  ),
});
const empty: typeof History.Type = { favorites: [], recent: [] };

export function remoteHistoryStorageKey(
  scope: readonly ["account", string] | readonly ["web", EnvironmentId, string],
) {
  const digest = bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(scope))));
  return `pac:remote-history:v1:${digest}`;
}

export function useRemoteHistoryKey(environmentId: EnvironmentId | null) {
  const snapshot = usePacSnapshot();
  const account = snapshot?.account;
  const owner = account?.status === "signed-in" ? account.user?.email.trim() : null;
  const session = useEnvironmentSessionId(!snapshot && !pacBridge() ? environmentId : null);
  if (owner) return remoteHistoryStorageKey(["account", owner]);
  return session && environmentId ? remoteHistoryStorageKey(["web", environmentId, session]) : null;
}

// Only store opaque environment/device keys. Resolve them against the live, authorized target list.
export function rememberRemoteConnection(scope: string | null, key: string, mode: PacScreenMode) {
  if (!scope) return;
  writeLocalStorageValue(
    scope,
    (previous) => ({
      ...previous,
      recent: [
        { key, mode, at: Date.now() },
        ...previous.recent.filter((entry) => entry.key !== key),
      ].slice(0, 30),
    }),
    empty,
    History,
  );
}

export function useRemoteHistory(environmentId: EnvironmentId | null) {
  const key = useRemoteHistoryKey(environmentId);
  const [history, setHistory] = useLocalStorage(
    key ?? "pac:remote-history:disabled",
    empty,
    History,
  );
  if (!key) return null;
  return {
    ...history,
    toggleFavorite(target: string) {
      setHistory((previous) => ({
        ...previous,
        favorites: previous.favorites.includes(target)
          ? previous.favorites.filter((key) => key !== target)
          : [target, ...previous.favorites],
      }));
    },
    clearRecent(prefix?: string) {
      setHistory((previous) => ({
        ...previous,
        recent: prefix ? previous.recent.filter((entry) => !entry.key.startsWith(prefix)) : [],
      }));
    },
  };
}
