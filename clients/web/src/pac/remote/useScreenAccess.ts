import {
  COMPUTER_LINK,
  remoteActionUsesScreen,
  type PacComputerLinkState,
  type PacRemoteWindowAction,
  type PacScreenCodec,
} from "@t3tools/pac-contracts";
import type { PacApi } from "../api";
import { usePacCachedRead } from "../cache/pacCache";
import type { LocalDeviceIdentity } from "../workspace/computerLink.logic";
import { isCommunity } from "../community";

/** Desktop screen sessions use the native controller. The SSH client never opens a screen. */
export function useScreenAccess(input: {
  api: PacApi | null;
  slug: string;
  environmentId: string | null;
  target: string | undefined;
  screenOpen: string | undefined;
  action: PacRemoteWindowAction;
  embedded: boolean;
  local: LocalDeviceIdentity | null;
  codec: PacScreenCodec | "checking" | undefined;
}) {
  const { api, slug, screenOpen, action } = input;
  const screen = remoteActionUsesScreen(action);
  const link = usePacCachedRead<PacComputerLinkState>({
    api,
    scope: null,
    path: isCommunity ? null : COMPUTER_LINK.state,
    query: screen ? { screen: slug, screenOpen } : {},
    timeoutMs: screen ? 15_000 : undefined,
  });
  return { ...link, opening: undefined };
}
