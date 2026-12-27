import type { DeviceDetail, DeviceForward } from "@t3tools/pac-contracts";

const isPort = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 65535;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function approvedPorts(device: DeviceDetail): number[] {
  const mirror = device.grants;
  if (
    !Array.isArray(device.caps) ||
    !device.caps.includes("forward.open") ||
    device.toggles?.forward !== true ||
    !isRecord(mirror) ||
    mirror.paused === true ||
    !isRecord(mirror.grants)
  )
    return [];
  const forward = mirror.grants.forward;
  if (!isRecord(forward) || forward.allow !== true || !Array.isArray(forward.ports)) return [];
  return Array.from(new Set(forward.ports.filter(isPort))).toSorted((a, b) => a - b);
}

/** The SSH registration and hardware channel can share a name without sharing an identity. */
export function devicePortState(devices: readonly DeviceDetail[] | undefined, deviceId: string) {
  if (!Array.isArray(devices) || !/^[A-Za-z0-9._:-]{1,128}$/u.test(deviceId)) return null;
  const matches = devices.filter((entry) => entry?.deviceId === deviceId);
  const device: DeviceDetail | undefined = matches.length === 1 ? matches[0] : undefined;
  if (
    !device ||
    device.online !== true ||
    device.paused !== false ||
    (device.status !== "available" && device.status !== "busy") ||
    !Array.isArray(device.forwards)
  )
    return null;
  const active = device.forwards.filter(
    (item) =>
      item?.deviceId === deviceId &&
      typeof item.callId === "string" &&
      /^[A-Za-z0-9_-]{1,128}$/u.test(item.callId) &&
      isPort(item.port) &&
      isPort(item.localPort),
  );
  const used = new Set(active.map((item) => item.port));
  const ports = approvedPorts(device).filter((port) => !used.has(port));
  return { deviceId, name: device.name, ports, active };
}

export type DevicePortState = NonNullable<ReturnType<typeof devicePortState>>;

/** Reconnects reissue the call ID even if the local address is unchanged. */
export function canChangeForward(state: DevicePortState | null, action: number | DeviceForward) {
  if (!state) return false;
  if (typeof action === "number") return state.ports.includes(action);
  return state.active.some(
    (item) =>
      item.deviceId === action.deviceId &&
      item.callId === action.callId &&
      item.port === action.port &&
      item.localPort === action.localPort,
  );
}
