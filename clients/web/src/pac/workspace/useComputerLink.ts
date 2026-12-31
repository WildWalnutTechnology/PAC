import { isHostPath } from "@t3tools/shared/path";
import { isPacProduct } from "../product";
import type { EnvironmentId } from "@t3tools/contracts";
import { COMPUTER_LINK, type PacComputerLinkState } from "@t3tools/pac-contracts";
import { useEffect, useState } from "react";
import { create } from "zustand";

import { usePacSnapshot } from "../account/pacAccountStore";
import type { PacApi } from "../api";
import {
  PAC_NAVIGATION_REUSE_MS,
  currentPacApi,
  pacCache,
  pacCacheKey,
  trackPacLoad,
  usePacCached,
} from "../cache/pacCache";
import {
  watchVerifiedDeviceLinks,
  type VerifiedLinkSample,
} from "../settings/useVerifiedDeviceLinks";
import { pacApiFor, usePacApiFor } from "../usePacApi";
import { workspaceItems } from "../workspaceScope";
import { usePacComputers } from "./useComputers";
import {
  needsLinkedPreview,
  linkHome,
  isCloudScratchpadPath,
  findPacLinkedPlace,
  linkedFileSource,
  linkedPreviewPath,
  localDeviceIdentity,
  buildPacWorkDevices,
  withMobilePeers,
  findPacLinkedProject,
  pacLinkPath,
  type PacWorkDevice,
} from "./computerLink.logic";
import { buildPacWorkPlaces, type PacWorkPlace } from "./workPlaces.logic";

interface LinkEntry {
  readonly state: PacComputerLinkState | null;
  readonly error: string | null;
  readonly loading: boolean;
}

/** Each cloud computer's link state, shared by the dialog, the header and the sidebar. */
const useLinkStore = create<{ readonly byComputer: Readonly<Record<string, LinkEntry>> }>(() => ({
  byComputer: {},
}));

const EMPTY: LinkEntry = { state: null, error: null, loading: false };

/** Where a cloud computer's last link state is saved, shown until it answers again. */
const savedLinkKey = (environmentId: string) => pacCacheKey(environmentId, "computer-link");

/** A null timestamp means the read is still running. */
const linkReads = new WeakMap<PacApi, { at: number | null }>();

/** Reads the cloud computer's link state; `refresh` makes it ask the account again first. */
async function loadPacComputerLink(
  environmentId: EnvironmentId,
  api: PacApi,
  options: {
    readonly refresh?: boolean;
    readonly reuseMs?: number;
    readonly background?: boolean;
  } = {},
): Promise<void> {
  const previous = linkReads.get(api);
  if (
    !options.refresh &&
    options.reuseMs &&
    previous &&
    (previous.at === null || performance.now() - previous.at < options.reuseMs)
  )
    return;
  const read: { at: number | null } = { at: null };
  linkReads.set(api, read);
  const current = () => linkReads.get(api) === read && currentPacApi(api) === api;
  const patch = (next: Partial<LinkEntry>) =>
    useLinkStore.setState((store) => ({
      byComputer: {
        ...store.byComputer,
        [environmentId]: { ...(store.byComputer[environmentId] ?? EMPTY), ...next },
      },
    }));
  patch({ loading: true });
  try {
    const load = api.get<PacComputerLinkState>(COMPUTER_LINK.state, {
      query: options.refresh ? { refresh: 1 } : {},
      signal: AbortSignal.timeout(15_000),
    });
    const state = await (options.background ? load : trackPacLoad(load));
    if (!current()) return;
    read.at = performance.now();
    pacCache.write(savedLinkKey(environmentId), state);
    patch({ state, error: null, loading: false });
  } catch (cause) {
    if (!current()) return;
    linkReads.delete(api);
    patch({ error: cause instanceof Error ? cause.message : String(cause), loading: false });
  }
}

const savedLinkState = (environmentId: string): PacComputerLinkState | null =>
  (pacCache.read(savedLinkKey(environmentId))?.data as PacComputerLinkState | undefined) ?? null;

export function readPacComputerLinkState(environmentId: string): PacComputerLinkState | null {
  return useLinkStore.getState().byComputer[environmentId]?.state ?? savedLinkState(environmentId);
}

interface PacComputerLink {
  readonly state: PacComputerLinkState | null;
  /** The account's devices as places to work, this device first. */
  readonly devices: ReadonlyArray<PacWorkDevice>;
  readonly error: string | null;
  readonly loading: boolean;
  readonly reload: () => void;
}

/** The devices the Agent of one cloud computer can work on over ssh. */
export function usePacComputerLink(
  environmentId: EnvironmentId | null,
  reuseMs = 0,
): PacComputerLink {
  const api = usePacApiFor(environmentId);
  const entry = useLinkStore((store) =>
    environmentId === null ? undefined : store.byComputer[environmentId],
  );
  const saved = usePacCached<PacComputerLinkState>(
    environmentId === null ? null : savedLinkKey(environmentId),
  );
  const localNode = usePacSnapshot()?.deviceNode;
  const state = withMobilePeers(entry?.state ?? saved?.data ?? null, localNode?.devices);
  const localDevice = localDeviceIdentity(localNode);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the device list from the cloud computer's PAC runtime, an external system
  useEffect(() => {
    if (environmentId === null || api === null) return;
    void loadPacComputerLink(environmentId, api, { reuseMs });
  }, [environmentId, api, reuseMs]);
  return {
    state,
    devices: buildPacWorkDevices(state, localDevice),
    error: entry?.error ?? null,
    loading: entry?.loading ?? (api !== null && environmentId !== null),
    reload: () => {
      if (environmentId !== null && api !== null) {
        void loadPacComputerLink(environmentId, api, { refresh: true });
      }
    },
  };
}

export function usePacFilePreview(environmentId: EnvironmentId, cwd: string, path: string | null) {
  const linked = isPacProduct() && path !== null && path !== "." && linkHome(cwd) !== undefined;
  const lookup = linked && !isCloudScratchpadPath(cwd, path);
  const { state, loading, reload } = usePacComputerLink(
    lookup ? environmentId : null,
    PAC_NAVIGATION_REUSE_MS,
  );
  const resolved = lookup && isHostPath(path) ? linkedPreviewPath(state, cwd, path) : path;
  const missing = lookup && !findPacLinkedPlace(state, cwd);
  const source =
    linked && resolved !== null && needsLinkedPreview(cwd, resolved)
      ? linkedFileSource(state, cwd, path)
      : null;
  return {
    pending: missing && loading,
    retry: missing && !loading ? reload : null,
    path: resolved,
    source,
    transfer: lookup && !source ? linkedFileSource(state, cwd, path, "transfer") : null,
  };
}

/** Every link state read so far, by cloud computer; the sidebar marks linked projects from it. */
export function usePacComputerLinks(): Readonly<Record<string, PacComputerLinkState | null>> {
  const peers = usePacSnapshot()?.deviceNode?.devices;
  const byComputer = useLinkStore((store) => store.byComputer);
  // A computer that has not answered yet in this run still has what it said last time.
  const computers = usePacComputers();
  const ids = new Set([
    ...computers.map((computer) => computer.environmentId as string),
    ...Object.keys(byComputer),
  ]);
  return Object.fromEntries(
    [...ids].map((environmentId) => [
      environmentId,
      withMobilePeers(byComputer[environmentId]?.state ?? savedLinkState(environmentId), peers),
    ]),
  );
}

/** Reads a cloud computer's link state again, through its prepared connection. */
export function reloadPacComputerLink(
  environmentId: EnvironmentId,
  options: { readonly refresh?: boolean } = {},
): void {
  const api = pacApiFor(environmentId);
  if (api) void loadPacComputerLink(environmentId, api, options);
}

export function warmPacComputerLink(id: EnvironmentId, api: PacApi) {
  void loadPacComputerLink(id, api, { reuseMs: PAC_NAVIGATION_REUSE_MS, background: true });
}

/** Scope before merging shared devices, so a probe from another host cannot enable this one. */
export function usePacWorkPlaces(
  probeDevices = true,
  environmentId: EnvironmentId | null = null,
): ReadonlyArray<PacWorkPlace> {
  const computers = workspaceItems(usePacComputers(), environmentId);
  const links = usePacComputerLinks();
  const localNode = usePacSnapshot()?.deviceNode;
  const localDevice = localDeviceIdentity(localNode);
  const onlineIds = computers
    .filter((computer) => computer.status === "online")
    .map((computer) => computer.environmentId)
    .join("\n");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the device lists from each cloud computer's PAC runtime, an external system
  useEffect(() => {
    for (const environmentId of onlineIds.split("\n")) {
      if (!environmentId) continue;
      const id = environmentId as EnvironmentId;
      const api = pacApiFor(id);
      if (api) warmPacComputerLink(id, api);
    }
  }, [onlineIds]);
  const [samples, setSamples] = useState<Record<string, VerifiedLinkSample | null>>({});
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- only an open picker needs live SSH checks from its online cloud computers.
  useEffect(() => {
    if (!probeDevices || !onlineIds) return;
    const stop = onlineIds.split("\n").map((id) =>
      watchVerifiedDeviceLinks(
        () => pacApiFor(id as EnvironmentId),
        (sample) => setSamples((current) => ({ ...current, [id]: sample })),
      ),
    );
    return () => stop.forEach((cancel) => cancel());
  }, [onlineIds, probeDevices]);
  const verifiedLinks = Object.fromEntries(
    Object.entries(samples).flatMap(([id, sample]) =>
      probeDevices &&
      sample &&
      !sample.signal.aborted &&
      sample.api === pacApiFor(id as EnvironmentId)
        ? [[id, withMobilePeers(sample.state, localNode?.devices)] as const]
        : [],
    ),
  );
  return buildPacWorkPlaces({ computers, links, verifiedLinks, localDevice });
}

/**
 * After a project was removed from a cloud computer: drops its link folder there when it had one.
 * Nothing on the device is touched. Best effort: a failure leaves the folder and is not reported.
 */
export async function forgetPacLinkedProject(
  environmentId: EnvironmentId,
  workspaceRoot: string,
): Promise<void> {
  try {
    const linked = findPacLinkedProject(
      useLinkStore.getState().byComputer[environmentId]?.state ?? savedLinkState(environmentId),
      workspaceRoot,
    );
    const api = pacApiFor(environmentId);
    if (linked === null || api === null) return;
    await api.delete(pacLinkPath(COMPUTER_LINK.project, linked));
    await loadPacComputerLink(environmentId, api);
  } catch {
    // The link folder stays; removing the project already succeeded.
  }
}
