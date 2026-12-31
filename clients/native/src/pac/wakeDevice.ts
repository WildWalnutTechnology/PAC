// oxlint-disable effecttsgo/global-timers -- bound the lifetime of this one-shot UDP socket
import type { PacNetworkNode } from "@t3tools/pac-account/model";
import { isScreenTargetId, normalizeWakeMac, type PacWakeResult } from "@t3tools/pac-contracts";

interface WakeSocket {
  once(event: "error", listener: () => void): void;
  bind(port: number, ready: () => void): void;
  setBroadcast(enabled: boolean): void;
  send(data: Uint8Array, port: number, address: string, done: (error: Error | null) => void): void;
  close(): void;
}

interface WakeDeps {
  readonly now: () => number;
  readonly socket: () => WakeSocket;
  readonly session: () => object | null;
  readonly localDeviceId: () => string | undefined;
  readonly networkNodes: () => Promise<
    ReadonlyArray<Pick<PacNetworkNode, "deviceId" | "online" | "onlineUnknown" | "deviceName">>
  >;
}

function magicPacket(normalized: string) {
  const address = normalized.split(":").map((part) => Number.parseInt(part, 16));
  const packet = new Uint8Array(102);
  packet.fill(0xff, 0, 6);
  for (let offset = 6; offset < packet.length; offset += 6) packet.set(address, offset);
  return packet;
}

async function broadcast(socket: WakeSocket, packet: Uint8Array, authorized: () => boolean) {
  return new Promise<PacWakeResult>((resolve) => {
    let closed = false;
    const finish = (result: PacWakeResult) => {
      if (closed) return;
      closed = true;
      clearTimeout(timeout);
      try {
        socket.close();
      } catch {
        // A failed bind may already have closed its handle.
      }
      resolve(result);
    };
    const timeout = setTimeout(() => finish("failed"), 3_000);
    socket.once("error", () => finish("failed"));
    try {
      socket.bind(0, () => {
        if (closed) return;
        try {
          if (!authorized()) return finish("unavailable");
          socket.setBroadcast(true);
          socket.send(packet, 9, "255.255.255.255", (error) => finish(error ? "failed" : "sent"));
        } catch {
          finish("failed");
        }
      });
    } catch {
      finish("failed");
    }
  });
}

/** One attempt at a time across devices. The renderer cannot choose the network endpoint or payload. */
export function makeWakeDevice(deps: WakeDeps) {
  let busy = false;
  let nextAttempt = 0;
  return async (
    deviceId: string,
    address: string,
    trusted: () => boolean,
  ): Promise<PacWakeResult> => {
    const mac = normalizeWakeMac(address);
    if (!mac || !isScreenTargetId(deviceId)) return "invalid";
    const session = deps.session();
    const local = deps.localDeviceId();
    if (!session || !isScreenTargetId(local) || local === deviceId || !trusted())
      return "unavailable";
    if (busy || deps.now() < nextAttempt) return "rate-limited";
    const authorized = () =>
      trusted() && deps.session() === session && deps.localDeviceId() === local;
    busy = true;
    try {
      const nodes = await deps.networkNodes().catch(() => []);
      if (!nodes.some((node) => node.deviceId === local && node.deviceName)) return "unavailable";
      const matches = nodes.filter((node) => node.deviceId === deviceId);
      const target = matches[0];
      if (!authorized() || matches.length !== 1 || !target?.deviceName || target.onlineUnknown)
        return "unavailable";
      if (target.online !== false) return "online";
      return await broadcast(deps.socket(), magicPacket(mac), authorized);
    } catch {
      return "failed";
    } finally {
      nextAttempt = deps.now() + 5_000;
      busy = false;
    }
  };
}
