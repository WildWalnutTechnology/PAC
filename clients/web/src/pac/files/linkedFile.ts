import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import type { EnvironmentId } from "@t3tools/contracts";
import { COMPUTER_LINK, FILES, type PacComputerLinkState } from "@t3tools/pac-contracts";
import type { PacApi } from "../api";
import {
  isCloudScratchpadPath,
  linkedFileSource,
  linkHome,
  pacLinkPath,
  type LinkedFileSource,
} from "../workspace/computerLink.logic";
import { readPacComputerLinkState } from "../workspace/useComputerLink";

export function requestLinkedFile(
  api: PacApi,
  source: LinkedFileSource,
  signal: AbortSignal,
  versionId?: string,
) {
  const { device, path } = source;
  const endpoint = device ? pacLinkPath(COMPUTER_LINK.files, device) : FILES.content;
  return api.request("GET", endpoint, {
    query: { path, ...(!device && versionId && { version: versionId }) },
    signal,
  });
}

/** null keeps the host's signed download. A missing device must never fall back to a host namesake. */
export async function linkedDownload(
  environmentId: EnvironmentId,
  api: PacApi | null,
  cwd: string,
  path: string,
  signal: AbortSignal,
) {
  if (!linkHome(cwd) || isCloudScratchpadPath(cwd, path)) return null;
  if (!api) throw new Error(m(msg("Reconnect to the environment and try again.")));
  const state =
    readPacComputerLinkState(environmentId) ??
    (await api.get<PacComputerLinkState>(COMPUTER_LINK.state, { signal }));
  signal.throwIfAborted();
  const source = linkedFileSource(state, cwd, path, "transfer");
  if (!source) throw new Error(m(msg("This file could not be loaded.")));
  return requestLinkedFile(api, source, signal);
}
