// oxlint-disable effecttsgo/node-builtin-import -- Ed25519 with node:crypto; the ticket payload is plain JSON the device parses.
/**
 * computer-link, 设备间直连的票据 (pac-node/docs/screen-protocol-v2.md 6): signed with this
 * computer's device-access key, which every device already trusts for this cloud computer in its
 * ssh.json. No I/O here.
 */
import * as NodeCrypto from "node:crypto";

import { isScreenTargetId, type PacScreenMode } from "@t3tools/pac-contracts";

const MAGIC = Buffer.from("openssh-key-v1\0", "latin1");
const PKCS8_ED25519 = Buffer.from("302e020100300506032b657004220420", "hex");
export const DIRECT_TICKET_TTL_SECONDS = 60;

class Reader {
  private at = 0;
  private readonly bytes: Buffer;
  constructor(bytes: Buffer) {
    this.bytes = bytes;
  }
  u32(): number {
    if (this.at + 4 > this.bytes.length) throw new Error("truncated key");
    const value = this.bytes.readUInt32BE(this.at);
    this.at += 4;
    return value;
  }
  string(): Buffer {
    const length = this.u32();
    if (this.at + length > this.bytes.length) throw new Error("truncated key");
    const value = this.bytes.subarray(this.at, this.at + length);
    this.at += length;
    return value;
  }
}

/**
 * The 32-byte seed of an unencrypted OpenSSH Ed25519 private key (`ssh-keygen -t ed25519 -N ""`),
 * checked against the public key it carries. Throws on anything else.
 */
export function openSshEd25519Seed(text: string): Buffer {
  const body =
    /-----BEGIN OPENSSH PRIVATE KEY-----([\s\S]+?)-----END OPENSSH PRIVATE KEY-----/u.exec(
      text,
    )?.[1];
  if (!body) throw new Error("not an OpenSSH private key");
  const raw = Buffer.from(body.replace(/\s+/gu, ""), "base64");
  if (!raw.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error("not an OpenSSH private key");
  const outer = new Reader(raw.subarray(MAGIC.length));
  const cipher = outer.string().toString("latin1");
  const kdf = outer.string().toString("latin1");
  outer.string();
  if (cipher !== "none" || kdf !== "none") throw new Error("the key has a passphrase");
  if (outer.u32() !== 1) throw new Error("the key file holds more than one key");
  outer.string();
  const inner = new Reader(outer.string());
  if (inner.u32() !== inner.u32()) throw new Error("the key file is damaged");
  if (inner.string().toString("latin1") !== "ssh-ed25519") throw new Error("not an Ed25519 key");
  const publicKey = inner.string();
  const secret = inner.string();
  if (publicKey.length !== 32 || secret.length !== 64) throw new Error("not an Ed25519 key");
  if (!secret.subarray(32).equals(publicKey)) throw new Error("the key file is damaged");
  return Buffer.from(secret.subarray(0, 32));
}

export const ed25519PrivateKey = (seed: Uint8Array): NodeCrypto.KeyObject =>
  NodeCrypto.createPrivateKey({
    key: Buffer.concat([PKCS8_ED25519, seed]),
    format: "der",
    type: "pkcs8",
  });

/** 100.64.0.0/10, the account network's addresses. */
export function isAccountNetworkIp(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(value);
  if (!match) return false;
  const octets = match.slice(1).map(Number);
  if (octets.some((octet, index) => octet > 255 || String(octet) !== match[index + 1])) {
    return false;
  }
  return octets[0] === 100 && octets[1]! >= 64 && octets[1]! <= 127;
}

export interface DirectTicketPayload {
  v: 1;
  aud: "pac-screen-direct";
  cloud: string;
  target: string;
  controllerIp: string;
  mode: PacScreenMode;
  controllerKey?: string;
  nonce: string;
  exp: number;
}

export function directTicketPayload(input: {
  cloud: string;
  target: string;
  controllerIp: string;
  mode: PacScreenMode;
  controllerKey?: string;
  nowMs: number;
  nonce?: Buffer;
}): DirectTicketPayload {
  if (!isScreenTargetId(input.target)) throw new Error("not a device id");
  return {
    v: 1,
    aud: "pac-screen-direct",
    cloud: input.cloud,
    target: input.target,
    controllerIp: input.controllerIp,
    mode: input.mode,
    ...(input.controllerKey === undefined ? {} : { controllerKey: input.controllerKey }),
    nonce: (input.nonce ?? NodeCrypto.randomBytes(32)).toString("base64url"),
    exp: Math.floor(input.nowMs / 1000) + DIRECT_TICKET_TTL_SECONDS,
  };
}

/** `base64url(payloadJSON) "." base64url(signature over those exact JSON bytes)`. */
export function signDirectTicket(payload: DirectTicketPayload, key: NodeCrypto.KeyObject): string {
  const json = Buffer.from(JSON.stringify(payload));
  const signature = NodeCrypto.sign(null, json, key);
  return `${json.toString("base64url")}.${signature.toString("base64url")}`;
}
