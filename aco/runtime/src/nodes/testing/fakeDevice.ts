// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- test double for pac-node, outside the Effect runtime.
/**
 * A TypeScript stand-in for pac-node: grpc-js client, Ed25519 signing key,
 * the handshake, a per-callId result cache (24h on the real device), and the
 * data-stream directions documented in ../README.md.
 */
import * as NodeCrypto from "node:crypto";

import * as grpc from "@grpc/grpc-js";

import {
  loadNodeChannelProto,
  type Chunk,
  type CloudMsg,
  type Invoke,
  type OpenStream,
  type Result,
} from "../proto.ts";

export interface FakeCapContext {
  device: FakeDevice;
  invoke: Invoke;
  args: Record<string, unknown>;
  /** Resolves with the OpenStream the cloud sent for this call. */
  stream(): Promise<OpenStream>;
}

export type FakeCapResult = {
  status?: "ok" | "denied" | "error" | "cancelled";
  result?: unknown;
  errorCode?: string;
  /** Bytes to upload on the call's data stream (device -> cloud). */
  file?: Buffer;
  /** Upload with a wrong sha256 on eof. */
  corruptHash?: boolean;
};

export type FakeCapHandler = (ctx: FakeCapContext) => Promise<FakeCapResult>;

export interface FakeDeviceOptions {
  port: number;
  deviceId: string;
  name?: string;
  caps: string[];
  grantsJson?: string;
  protocol?: number;
  handlers?: Record<string, FakeCapHandler>;
  /** Sign with a different key (bad proof). */
  wrongKey?: boolean;
  signingKey?: ReturnType<typeof generateSigningKey>;
  /** Protocol 2: called with each GrantsRequest; return the outcome to report back (or nothing). */
  onGrantsRequest?: (request: {
    requestId: string;
    ops: Record<string, unknown>[];
    requestedBy: string;
  }) => Record<string, unknown> | undefined;
  /** Called with OpenStream messages that are not for a running call (kind forward). */
  onOpenStream?: (open: OpenStream) => void;
}

export function generateSigningKey() {
  const { privateKey, publicKey } = NodeCrypto.generateKeyPairSync("ed25519");
  const jwk = publicKey.export({ format: "jwk" }) as { x: string };
  return { privateKey, publicKeyB64: Buffer.from(jwk.x, "base64url").toString("base64") };
}

export class FakeDevice {
  readonly key: ReturnType<typeof generateSigningKey>;
  readonly received: CloudMsg[] = [];
  readonly invokes: Invoke[] = [];
  /** Executions actually performed (cache hits do not count). */
  readonly executions = new Map<string, number>();
  readonly resultCache = new Map<string, { result: FakeCapResult; resultMsg?: Result }>();
  /** When set, the next result for this cap is computed and cached but never sent, and the connection drops. */
  dropNextResultFor: string | undefined;
  /** Don't answer heartbeats / send any. */
  silent = false;
  sessionId: string | undefined;
  private client: grpc.Client & Record<string, (...args: unknown[]) => unknown>;
  private control: grpc.ClientDuplexStream<unknown, CloudMsg> | undefined;
  private readonly streamWaiters = new Map<string, Array<(open: OpenStream) => void>>();
  private readonly openStreams = new Map<string, OpenStream>();
  private hbTimer: ReturnType<typeof setInterval> | undefined;

  readonly options: FakeDeviceOptions;

  constructor(options: FakeDeviceOptions) {
    this.options = options;
    this.key = options.signingKey ?? generateSigningKey();
    const { Client } = loadNodeChannelProto();
    this.client = new Client(
      `127.0.0.1:${options.port}`,
      grpc.credentials.createInsecure(),
    ) as never;
  }

  /** Runs the handshake. Resolves on Ready, rejects with the gRPC error otherwise. */
  connect(heartbeatMs?: number): Promise<string> {
    this.stopHeartbeat();
    return new Promise((resolve, reject) => {
      const control = (this.client.Control as () => grpc.ClientDuplexStream<unknown, CloudMsg>)();
      this.control = control;
      let ready = false;
      control.on("data", (message: CloudMsg) => {
        this.received.push(message);
        switch (message.msg) {
          case "challenge": {
            const nonce = (message as { challenge: { nonce: Buffer } }).challenge.nonce;
            const data = Buffer.concat([nonce, Buffer.from(this.options.deviceId, "utf8")]);
            const key = this.options.wrongKey
              ? generateSigningKey().privateKey
              : this.key.privateKey;
            control.write({ proof: { signature: NodeCrypto.sign(null, data, key) } });
            control.write({ grants: { version: 1, json: this.options.grantsJson ?? "" } });
            return;
          }
          case "ready": {
            ready = true;
            this.sessionId = (message as { ready: { sessionId: string } }).ready.sessionId;
            if (heartbeatMs) {
              let seq = 0;
              this.hbTimer = setInterval(() => {
                if (!this.silent)
                  control.write({
                    heartbeat: { seq: ++seq, cpu: 12, path: "direct", userActive: false },
                  });
              }, heartbeatMs);
            }
            resolve(this.sessionId);
            return;
          }
          case "invoke":
            void this.onInvoke((message as { invoke: Invoke }).invoke);
            return;
          case "grantsRequest": {
            const req = (
              message as {
                grantsRequest: { requestId: string; opsJson: string; requestedBy: string };
              }
            ).grantsRequest;
            const reply = this.options.onGrantsRequest?.({
              requestId: req.requestId,
              ops: JSON.parse(req.opsJson) as Record<string, unknown>[],
              requestedBy: req.requestedBy,
            });
            if (reply) this.sendEvent("grants-request", { request_id: req.requestId, ...reply });
            return;
          }
          case "openStream": {
            const open = (message as { openStream: OpenStream }).openStream;
            if (open.kind === "forward") {
              this.options.onOpenStream?.(open);
              return;
            }
            this.openStreams.set(open.callId, open);
            for (const waiter of this.streamWaiters.get(open.callId) ?? []) waiter(open);
            this.streamWaiters.delete(open.callId);
            return;
          }
          default:
            return;
        }
      });
      control.on("error", (error: grpc.ServiceError) => {
        if (this.control === control) this.stopHeartbeat();
        if (!ready) reject(error);
      });
      control.on("end", () => {
        if (this.control === control) this.stopHeartbeat();
      });
      control.write({
        hello: {
          deviceId: this.options.deviceId,
          version: "test",
          protocol: this.options.protocol ?? 1,
          caps: this.options.caps,
          grantsVersion: 1,
          name: this.options.name ?? "fake",
          os: "darwin",
        },
      });
    });
  }

  sendEvent(kind: string, data: unknown) {
    this.control?.write({ event: { kind, json: JSON.stringify(data) } });
  }

  sendGrants(version: number, json: string) {
    this.control?.write({ grants: { version, json } });
  }

  heartbeat(userActive: boolean) {
    this.control?.write({ heartbeat: { seq: 1, cpu: 5, path: "direct", userActive } });
  }

  /** Opens a duplex Data call (terminal / forward), sending the opening chunk. */
  openDuplex(streamId: string, hello: string): grpc.ClientDuplexStream<Partial<Chunk>, Chunk> {
    const call = (this.client.Data as () => grpc.ClientDuplexStream<Partial<Chunk>, Chunk>)();
    call.write({ streamId, seq: 0, data: Buffer.alloc(0), eof: false, meta: hello });
    return call;
  }

  /** Drops the control connection (like a network cut). */
  disconnect() {
    this.stopHeartbeat();
    this.control?.cancel();
    this.control = undefined;
  }

  close() {
    this.disconnect();
    this.client.close();
  }

  private stopHeartbeat() {
    if (this.hbTimer) clearInterval(this.hbTimer);
    this.hbTimer = undefined;
  }

  private waitStream(callId: string): Promise<OpenStream> {
    return new Promise((resolve) => {
      const list = this.streamWaiters.get(callId) ?? [];
      list.push(resolve);
      this.streamWaiters.set(callId, list);
    });
  }

  private async onInvoke(invoke: Invoke) {
    this.invokes.push(invoke);
    // A new connection gets a new OpenStream; forget the old one.
    this.openStreams.delete(invoke.callId);
    const streamPromise = this.waitStream(invoke.callId);
    let cached = this.resultCache.get(invoke.callId);
    if (!cached) {
      const handler = this.options.handlers?.[invoke.cap];
      const args = JSON.parse(invoke.argsJson || "{}") as Record<string, unknown>;
      this.executions.set(invoke.cap, (this.executions.get(invoke.cap) ?? 0) + 1);
      const result: FakeCapResult = handler
        ? await handler({ device: this, invoke, args, stream: () => streamPromise })
        : { status: "error", errorCode: "not_implemented" };
      cached = { result };
      this.resultCache.set(invoke.callId, cached);
      if (this.dropNextResultFor === invoke.cap) {
        this.dropNextResultFor = undefined;
        this.disconnect();
        return;
      }
    }
    const control = this.control;
    if (!control) return;
    const r = cached.result;
    const streamIds: string[] = [];
    if (r.file) {
      const open = this.openStreams.get(invoke.callId) ?? (await streamPromise);
      await this.upload(open.streamId, r.file, r.corruptHash).catch(() => undefined);
      streamIds.push(open.streamId);
    }
    control.write({
      result: {
        callId: invoke.callId,
        status: r.status ?? "ok",
        resultJson: r.result === undefined ? "" : JSON.stringify(r.result),
        errorCode: r.errorCode ?? "",
        errorMessage: "",
        streamIds,
      },
    });
  }

  /** Device -> cloud upload on a Data RPC. Resolves with the cloud's ack chunk. */
  upload(streamId: string, data: Buffer, corrupt = false): Promise<Chunk> {
    return new Promise((resolve, reject) => {
      const call = (this.client.Data as () => grpc.ClientDuplexStream<Partial<Chunk>, Chunk>)();
      let ack: Chunk | undefined;
      call.on("data", (chunk: Chunk) => {
        ack = chunk;
      });
      call.on("error", reject);
      call.on("end", () => (ack ? resolve(ack) : reject(new Error("no ack"))));
      const size = 1000;
      let seq = 0;
      for (let offset = 0; offset < data.length; offset += size) {
        call.write({
          streamId,
          seq: seq++,
          data: data.subarray(offset, offset + size),
          eof: false,
        });
      }
      const sha = NodeCrypto.createHash("sha256")
        .update(corrupt ? Buffer.from("x") : data)
        .digest("hex");
      call.write({ streamId, seq: seq++, data: Buffer.alloc(0), eof: true, sha256: sha });
      call.end();
    });
  }

  /** Cloud -> device: open Data with the stream id, read the file back, verify sha256. */
  download(streamId: string): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const call = (this.client.Data as () => grpc.ClientDuplexStream<Partial<Chunk>, Chunk>)();
      const parts: Buffer[] = [];
      call.on("data", (chunk: Chunk) => {
        parts.push(chunk.data);
        if (chunk.eof) {
          const data = Buffer.concat(parts);
          const sha = NodeCrypto.createHash("sha256").update(data).digest("hex");
          call.end();
          if (sha !== chunk.sha256) reject(new Error("sha mismatch"));
          else resolve(data);
        }
      });
      call.on("error", reject);
      call.write({ streamId, seq: 0, data: Buffer.alloc(0), eof: false });
    });
  }
}
