// oxlint-disable effecttsgo/node-builtin-import -- plain TypeScript PAC module outside the Effect runtime.
/**
 * Loads pac-proto/pac/node/v1/channel.proto at runtime (no generated code)
 * and describes the message shapes as proto-loader decodes them
 * (camelCase fields, longs as numbers, bytes as Buffer, `msg` names the oneof).
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as grpc from "@grpc/grpc-js";
import * as protoLoader from "@grpc/proto-loader";

import { locatePacAssetDir } from "../assets.ts";

const PROTO_RELATIVE = "pac/node/v1/channel.proto";

/** pac-proto/ (env PAC_PROTO_DIR, beside the executable, or the checkout); throws when missing. */
export function resolveProtoDir(): string {
  const dir = locatePacAssetDir("pac-proto");
  if (dir && NodeFS.existsSync(NodePath.join(dir, PROTO_RELATIVE))) return dir;
  throw new Error("pac-proto/pac/node/v1/channel.proto not found; set PAC_PROTO_DIR.");
}

export interface NodeChannelProto {
  service: grpc.ServiceDefinition;
  Client: grpc.ServiceClientConstructor;
}

let cached: NodeChannelProto | undefined;

export function loadNodeChannelProto(): NodeChannelProto {
  if (cached) return cached;
  const protoDir = resolveProtoDir();
  const definition = protoLoader.loadSync(PROTO_RELATIVE, {
    includeDirs: [protoDir],
    keepCase: false,
    longs: Number,
    enums: String,
    defaults: true,
    oneofs: true,
  });
  const pkg = grpc.loadPackageDefinition(definition) as unknown as {
    pac: { node: { v1: { NodeChannel: grpc.ServiceClientConstructor } } };
  };
  const Client = pkg.pac.node.v1.NodeChannel;
  cached = { service: Client.service, Client };
  return cached;
}

export interface Hello {
  deviceId: string;
  version: string;
  protocol: number;
  caps: string[];
  grantsVersion: number;
  name: string;
  os: string;
}
export interface Proof {
  signature: Buffer;
}
export interface Grants {
  version: number;
  json: string;
}
export interface Heartbeat {
  seq: number;
  cpu: number;
  gpuMemUsed: number;
  userActive: boolean;
  path: string;
}
export interface Source {
  threadId: string;
  botId: string;
  initiator: string;
}
export interface Invoke {
  callId: string;
  cap: string;
  argsJson: string;
  leaseId: string;
  leaseGen: number;
  deadlineUnixMs: number;
  source: Source;
  leaseTtlSec?: number;
}
export interface Result {
  callId: string;
  status: string;
  resultJson: string;
  errorCode: string;
  errorMessage: string;
  streamIds: string[];
}
export interface Cancel {
  callId: string;
  reason: string;
}
export interface OpenStream {
  callId: string;
  streamId: string;
  kind: string;
  paramsJson: string;
}
export interface GrantsRequest {
  requestId: string;
  opsJson: string;
  requestedBy: string;
  reason: string;
}
export interface DeviceEvent {
  kind: string;
  json: string;
}
export interface Chunk {
  streamId: string;
  seq: number;
  data: Buffer;
  eof: boolean;
  sha256: string;
  meta?: string;
}

export type NodeMsg =
  | { msg: "hello"; hello: Hello }
  | { msg: "proof"; proof: Proof }
  | { msg: "grants"; grants: Grants }
  | { msg: "heartbeat"; heartbeat: Heartbeat }
  | { msg: "result"; result: Result }
  | { msg: "event"; event: DeviceEvent };

/** What we write on the control stream: exactly one field set. */
export type CloudMsgOut =
  | { challenge: { nonce: Buffer } }
  | { ready: { sessionId: string; heartbeatSec: number; protocol?: number } }
  | { invoke: Invoke }
  | { cancel: Cancel }
  | { openStream: OpenStream }
  | { heartbeat: Partial<Heartbeat> }
  | { grantsRequest: GrantsRequest };

export type CloudMsg = CloudMsgOut & { msg: keyof CloudMsgOut };
