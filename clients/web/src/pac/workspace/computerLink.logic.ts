import { filePreviewKind, mediaKindFromPath } from "@t3tools/shared/filePreview";
import {
  isHostPath,
  isNetworkPath,
  isWindowsDrivePath,
  resolveWorkspaceFilePath,
  stripSlashPrefixedWindowsDrive,
  workspaceRelativeFilePath,
} from "@t3tools/shared/path";
import {
  COMPUTER_LINK,
  isMobilePeerOs,
  type PacComputerLinkState,
  type PacLinkedDevice,
} from "@t3tools/pac-contracts";
import { compareDisplayNames } from "../messages";

/**
 * 设备链接 (computer link) as the workspace shows it: the account's devices are places to work,
 * and the Agent of a cloud computer does the work there over ssh.
 */
type PacLinkRoute = (typeof COMPUTER_LINK)[keyof typeof COMPUTER_LINK];

export function pacLinkPath(
  route: PacLinkRoute,
  params: { readonly slug: string; readonly name?: string; readonly deviceId?: string },
): string {
  return route
    .replace(":slug", encodeURIComponent(params.slug))
    .replace(":deviceId", encodeURIComponent(params.deviceId ?? ""))
    .replace(":name", encodeURIComponent(params.name ?? ""));
}

/** Why a device cannot take work right now; null when `ssh <slug>` is expected to work. */
export type PacDeviceBlocker = "offline" | "control-off" | "not-set-up";

export function pacDeviceBlocker(
  device: Pick<PacLinkedDevice, "online" | "controlEnabled" | "ready">,
): PacDeviceBlocker | null {
  if (!device.controlEnabled) return "control-off";
  if (!device.ready) return "not-set-up";
  return device.online ? null : "offline";
}

export interface PacWorkDevice extends PacLinkedDevice {
  /** The device this App runs on. */
  readonly isLocal: boolean;
  readonly blocker: PacDeviceBlocker | null;
}

export type LocalDeviceIdentity = { readonly hostname: string | null; readonly deviceId?: string };

/** Older desktop snapshots expose the registration on the account network entry. */
export function localDeviceIdentity(
  node:
    | (LocalDeviceIdentity & {
        readonly address?: string | null;
        readonly devices?: readonly {
          hostname: string;
          address: string | null;
          deviceId?: string;
        }[];
      })
    | null
    | undefined,
): LocalDeviceIdentity | null {
  if (!node || node.deviceId) return node ?? null;
  const peers = node.devices ?? [];
  const registration =
    node.address && peers.find((peer) => peer.address === node.address)?.deviceId;
  if (registration) return { hostname: node.hostname, deviceId: registration };
  return peers.filter((peer) => peer.hostname === node.hostname).length > 1 ? null : node;
}

export function findLocalLinkedDevice(
  devices: readonly PacLinkedDevice[],
  local: LocalDeviceIdentity | null,
): PacLinkedDevice | undefined {
  if (local?.deviceId) return devices.find((device) => device.id === local.deviceId);
  if (!local?.hostname) return undefined;
  const matches = devices.filter((device) => device.hostname === local.hostname);
  return matches.length === 1 ? matches[0] : undefined;
}

export function isMobileConnection(device: {
  readonly os: string | null;
  readonly mobile?: boolean;
}): boolean {
  return device.mobile ?? isMobilePeerOs(device.os);
}

// Older ACO versions only report the registration OS. Match local network evidence by ID.
export function withMobilePeers(
  state: PacComputerLinkState | null,
  peers: readonly { readonly deviceId?: string; readonly os: string | null }[] | undefined,
): PacComputerLinkState | null {
  if (!state || !peers?.length) return state;
  const ids = new Set(
    peers.flatMap((peer) => (peer.deviceId && isMobilePeerOs(peer.os) ? [peer.deviceId] : [])),
  );
  if (!ids.size) return state;
  return {
    ...state,
    devices: state.devices.map((device) =>
      device.mobile === undefined && ids.has(device.id) ? { ...device, mobile: true } : device,
    ),
  };
}

/** The account's devices as places to work: this device first, then the ones that can take work. */
export function buildPacWorkDevices(
  state: Pick<PacComputerLinkState, "devices"> | null | undefined,
  local: LocalDeviceIdentity | null,
): PacWorkDevice[] {
  const self = findLocalLinkedDevice(state?.devices ?? [], local);
  const devices = (state?.devices ?? [])
    .filter((device) => !isMobileConnection(device))
    .map((device): PacWorkDevice => ({
      ...device,
      isLocal: device === self,
      blocker: pacDeviceBlocker(device),
    }));
  const rank = (device: PacWorkDevice) => (device.isLocal ? 0 : 2) + (device.blocker ? 1 : 0);
  return devices.toSorted(
    (left, right) => rank(left) - rank(right) || compareDisplayNames(left.name, right.name),
  );
}

/** The folder name a linked project gets: the last segment of its path on the device. */
export function pacLinkProjectName(remotePath: string): string {
  const segments = remotePath
    .trim()
    .split(/[\\/]+/u)
    .filter((segment) => segment !== "" && segment !== "~");
  return segments.at(-1) ?? "";
}

export interface PacLinkedPlace {
  readonly device: PacLinkedDevice;
  /** The path on the device, when the folder is a linked project (not the device folder itself). */
  readonly remotePath: string | null;
}

/** The device a workspace root on the cloud computer stands for; null for an ordinary folder. */
export function findPacLinkedPlace(
  state: Pick<PacComputerLinkState, "devices"> | null | undefined,
  workspaceRoot: string | null | undefined,
): PacLinkedPlace | null {
  const root = workspaceRoot?.replace(/\/+$/u, "") ?? "";
  if (root === "") return null;
  for (const device of state?.devices ?? []) {
    const folder = device.folder.replace(/\/+$/u, "");
    if (folder === "" || (root !== folder && !root.startsWith(`${folder}/`))) continue;
    const project = device.projects
      .filter((entry) => workspaceRelativeFilePath(root, entry.folder) !== null)
      .sort((a, b) => b.folder.length - a.folder.length)[0];
    if (!project) return { device, remotePath: null };
    const relative = workspaceRelativeFilePath(root, project.folder);
    const remotePath =
      relative && relative !== "."
        ? project.remotePath.replace(/[\\/]+$/u, "") + "/" + relative
        : project.remotePath;
    return { device, remotePath };
  }
  return null;
}

/** A device-absolute link in an agent reply is relative to the device project, even when
 * the thread's cwd is a link folder on the cloud computer. */
export function linkedPreviewPath(
  state: Pick<PacComputerLinkState, "devices"> | null,
  cwd: string,
  path: string,
): string {
  const place = findPacLinkedPlace(state, cwd);
  if (place?.remotePath) {
    const relative = workspaceRelativeFilePath(path, cwd);
    if (relative !== null) return relative;
  }
  for (const project of place?.device.projects ?? []) {
    const subdir = workspaceRelativeFilePath(cwd, project.folder);
    if (subdir === null) continue;
    const projectRoot = isWindowsDrivePath(stripSlashPrefixedWindowsDrive(project.remotePath))
      ? project.remotePath.replaceAll("\\", "/")
      : project.remotePath;
    const root = subdir === "." ? projectRoot : `${projectRoot.replace(/\/+$/u, "")}/${subdir}`;
    const relative = workspaceRelativeFilePath(path, root);
    if (relative !== null) return relative;
  }
  return path;
}

/** PAC link folders live at <cloud home>/computers/<slug>[/<project>]. */
export function linkHome(cwd: string | undefined): string | undefined {
  return cwd?.match(/^(.+?)\/computers\/[^/]+(?:\/|$)/u)?.[1];
}

function isCloudFile(home: string, path: string): boolean {
  return (
    workspaceRelativeFilePath(path, home) !== null &&
    workspaceRelativeFilePath(path, `${home}/computers`) === null
  );
}

/** Claude runs on the cloud host even for a linked project. Its scratchpad is outside
 * the Files home and needs a signed asset URL instead of a home-relative read. */
export function isCloudScratchpadPath(cwd: string, path: string): boolean {
  if (!path.startsWith("/tmp/claude-")) return false;
  const home = linkHome(cwd);
  const project = /^\/tmp\/claude-\d+\/([^/]+)\/[^/]+\/scratchpad\//u.exec(path)?.[1];
  return (
    home !== undefined &&
    project !== undefined &&
    project.startsWith(`${home}/computers/`.replace(/[^a-zA-Z0-9]/gu, "-")) &&
    !path.split("/").some((part) => part === ".." || part.toLowerCase() === ".git")
  );
}

export function isCloudScratchpadMedia(cwd: string, path: string): boolean {
  return isCloudScratchpadPath(cwd, path) && mediaKindFromPath(path) !== null;
}

export function isLinkedHomePath(cwd: string | undefined, path: string): boolean {
  return (path.startsWith("~/") || path.startsWith("~\\")) && linkHome(cwd) !== undefined;
}

/** Cloud-hosted media keeps its normal inline player and streaming URL. */
export function isLinkedDeviceMedia(cwd: string | undefined, path: string): boolean {
  if (!cwd) return false;
  const home = linkHome(cwd);
  return home !== undefined && !isCloudFile(home, path) && !isCloudScratchpadMedia(cwd, path);
}

export function needsLinkedPreview(cwd: string, path: string): boolean {
  if (!linkHome(cwd) || isCloudScratchpadMedia(cwd, path)) return false;
  if (isHostPath(path)) return true;
  const kind = filePreviewKind({ name: path });
  return kind !== "text" && kind !== "markdown" && kind !== "mermaid" && kind !== "unsupported";
}

export interface LinkedFileSource {
  readonly path: string;
  /** null selects the cloud computer of the thread. */
  readonly device: PacLinkedDevice | null;
  readonly scratchpadCwd?: string;
}

/** Text inside a project keeps its editor. Device media needs bytes from the device even
 * inside the project, since asset URLs otherwise point at the cloud's link folder. */
export function linkedFileSource(
  state: Pick<PacComputerLinkState, "devices"> | null,
  cwd: string,
  requested: string,
  purpose: "preview" | "transfer" = "preview",
): LinkedFileSource | null {
  if (isNetworkPath(requested)) return null;
  if (isCloudScratchpadPath(cwd, requested)) {
    return purpose === "preview" && mediaKindFromPath(requested) !== null
      ? null
      : { path: requested, device: null, scratchpadCwd: cwd };
  }
  const place = findPacLinkedPlace(state, cwd);
  if (!place) return null;
  const path = isHostPath(requested) ? linkedPreviewPath(state, cwd, requested) : requested;
  if (
    path === "." ||
    path === "" ||
    isNetworkPath(path) ||
    (purpose === "preview" && !needsLinkedPreview(cwd, path))
  )
    return null;
  const { device, remotePath } = place;
  const windows = device.os === "windows";
  const normalized = windows ? path.replaceAll("\\", "/") : path;
  if (normalized.split("/").some((part) => part === ".." || part.toLowerCase() === ".git")) {
    return null;
  }

  const home = linkHome(device.folder);
  if (!home || workspaceRelativeFilePath(path, `${home}/computers`) !== null) return null;
  if (isCloudFile(home, path)) return { path, device: null };
  if (isHostPath(path)) {
    return { path: normalized, device };
  }
  if (!remotePath) return null;
  const absolutePath = resolveWorkspaceFilePath(normalized, remotePath);
  return { path: windows ? absolutePath.replaceAll("\\", "/") : absolutePath, device };
}

/** The linked project whose link folder is exactly `workspaceRoot`, as its DELETE route names it. */
export function findPacLinkedProject(
  state: Pick<PacComputerLinkState, "devices"> | null | undefined,
  workspaceRoot: string | null | undefined,
): { readonly slug: string; readonly name: string } | null {
  const root = workspaceRoot?.replace(/\/+$/u, "") ?? "";
  if (root === "") return null;
  for (const device of state?.devices ?? []) {
    const project = device.projects.find((entry) => entry.folder.replace(/\/+$/u, "") === root);
    if (project) return { slug: device.slug, name: project.name };
  }
  return null;
}

/** Select values of the work-place picker: a cloud computer or one of the account's devices. */
export const pacComputerValue = (environmentId: string) => `env:${environmentId}`;
export const pacDeviceValue = (slug: string) => `dev:${slug}`;

export type PacWorkPlacePick =
  | { readonly kind: "none" }
  | { readonly kind: "device"; readonly slug: string }
  | {
      readonly kind: "computer";
      readonly environmentId: string;
      /** The session was on a device: it goes back to the computer's own scratch folder. */
      readonly leavesDevice: boolean;
    };

/** What picking a row of the work-place picker does; a device that cannot take work does nothing. */
export function resolvePacWorkPlacePick(input: {
  readonly value: string | null;
  readonly currentValue: string;
  readonly devices: ReadonlyArray<Pick<PacWorkDevice, "slug" | "blocker">>;
}): PacWorkPlacePick {
  const { value, currentValue } = input;
  if (value === null || value === currentValue) return { kind: "none" };
  if (value.startsWith("dev:")) {
    const device = input.devices.find((entry) => pacDeviceValue(entry.slug) === value);
    return device && device.blocker === null
      ? { kind: "device", slug: device.slug }
      : { kind: "none" };
  }
  if (value.startsWith("env:")) {
    return {
      kind: "computer",
      environmentId: value.slice(4),
      leavesDevice: currentValue.startsWith("dev:"),
    };
  }
  return { kind: "none" };
}
