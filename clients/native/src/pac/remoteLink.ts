import type {
  PacDeviceNodeEntry,
  PacComputer as AccountComputer,
} from "@t3tools/pac-account/model";
import type { PacComputer, PacDeviceNode } from "@t3tools/pac-bridge";
import type { MessageBoxOptions } from "electron";
import { msg } from "gt-i18n";

import { m } from "../i18n/messages.ts";

import type { PacRemoteRequest } from "./deepLinks.ts";
import { pairedRemoteEnvironment } from "./remoteWindowSsh.ts";
import { parseRemoteWindowInput, type PacRemoteWindowInput } from "./remoteWindows.ts";

interface Dependencies {
  readonly owner: () => { epoch: number; email: string } | null;
  readonly computer: (id: string) => PacComputer | null;
  readonly local: () => Pick<PacDeviceNode, "deviceId" | "hostname">;
  readonly account: () => Promise<{
    user: { email: string } | null;
    computers: readonly AccountComputer[];
  }>;
  readonly devices: () => Promise<readonly PacDeviceNodeEntry[]>;
  readonly catalog: () => Promise<string | null>;
  readonly confirm: (options: MessageBoxOptions) => Promise<{ response: number }>;
  readonly open: (input: PacRemoteWindowInput) => Promise<unknown>;
}

const actions = {
  control: { question: msg("Control the remote desktop?"), label: msg("Control desktop") },
  view: {
    question: msg("View the remote desktop without controlling it?"),
    label: msg("View only"),
  },
  files: { question: msg("Open remote files?"), label: msg("Open remote files") },
  terminal: { question: msg("Open the remote terminal?"), label: msg("Open remote terminal") },
};

const clean = (label: string) =>
  label
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ")
    .trim()
    .slice(0, 80);

/** Resolve OS links in the main process. Only after consent can the usual window authenticate
 * to ACO and check the selected device's live permissions. Never pair or prepare a session here. */
export async function openRemoteLink(request: PacRemoteRequest, deps: Dependencies) {
  const owner = deps.owner();
  if (!owner) throw new Error(m(msg("Sign in to PAC first.")));
  const { computerId, deviceId, action } = request;
  const changed = () =>
    new Error(m(msg("The account, device or connection has changed. Open the link again.")));
  const current = () => {
    const active = deps.owner();
    if (active?.epoch !== owner.epoch || active.email !== owner.email) throw changed();
  };

  const resolve = async () => {
    current();
    const [account, devices, raw] = await Promise.all([
      deps.account(),
      deps.devices(),
      deps.catalog(),
    ]);
    current();
    if (account.user?.email !== owner.email) throw changed();
    const computers = account.computers.filter((computer) => computer.id === computerId);
    const [computer] = computers;
    const cached = deps.computer(computerId);
    if (
      !computer ||
      computers.length !== 1 ||
      !cached ||
      cached.id !== computerId ||
      cached.directConfirmationRequired ||
      cached.connectionState !== "ready" ||
      cached.connectionApplied !== cached.connectionMode ||
      computer.connectionState !== "ready" ||
      computer.connectionMode !== computer.connectionApplied ||
      cached.connectionMode !== computer.connectionMode ||
      cached.connectionRevision !== computer.connectionRevision
    )
      throw new Error(m(msg("Connect to this cloud computer in PAC first.")));

    const entries = devices.filter((entry) => entry.id === deviceId);
    const [device] = entries;
    const local = deps.local();
    if (
      !device ||
      entries.length !== 1 ||
      !device.sshEnabled ||
      (computer.connectionMode === "gateway" && !device.sshGatewayEnabled) ||
      !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(device.hostname) ||
      devices.some(
        (other) => other !== device && other.hostname.toLowerCase() === device.hostname,
      ) ||
      local.deviceId === deviceId ||
      local.hostname?.toLowerCase() === device.hostname
    )
      throw new Error(
        m(msg("This cloud computer cannot reach the device. Check device permissions.")),
      );

    const route = pairedRemoteEnvironment(raw, cached.target);
    if (!route) throw new Error(m(msg("Check the pairing status of this cloud computer in PAC.")));
    const input = parseRemoteWindowInput({
      environmentId: route.environmentId,
      slug: device.hostname,
      name: clean(device.name),
      deviceId,
      action,
    });
    const detail = [
      clean(account.user.email),
      clean(computer.label) + " · " + computerId,
      input.name + " · " + input.slug + " · " + deviceId,
    ].join("\n");
    return {
      input,
      detail,
      connection: route.connectionId,
      mode: computer.connectionMode,
      revision: computer.connectionRevision,
    };
  };

  const before = await resolve();
  current();
  const result = await deps.confirm({
    type: "question",
    message: m(actions[action].question),
    detail: before.detail,
    buttons: [m(msg("Cancel")), m(actions[action].label)],
    defaultId: 0,
    cancelId: 0,
  });
  if (result.response !== 1) return;

  // A system dialog can stay open across sign-out, revocation or a new SSH pairing.
  const after = await resolve();
  current();
  if (
    before.detail !== after.detail ||
    before.input.environmentId !== after.input.environmentId ||
    before.input.slug !== after.input.slug ||
    before.connection !== after.connection ||
    before.mode !== after.mode ||
    before.revision !== after.revision
  )
    throw changed();
  await deps.open(after.input);
}
