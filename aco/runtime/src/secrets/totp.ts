// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- Pure RFC 6238 TOTP over node:crypto.
import * as NodeCrypto from "node:crypto";

import { PacHttpError } from "../util.ts";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export interface VaultTotp {
  secret: string;
  algorithm: "SHA1" | "SHA256" | "SHA512";
  digits: number;
  period: number;
}

const DEFAULTS = { algorithm: "SHA1", digits: 6, period: 30 } as const;

// Match the Bot login form's supported algorithms, lengths and time steps.
function parameters(algorithm: unknown, digits: unknown, period: unknown) {
  if (algorithm !== "SHA1" && algorithm !== "SHA256" && algorithm !== "SHA512") return null;
  if (typeof digits !== "number" || !Number.isInteger(digits) || digits < 6 || digits > 8)
    return null;
  if (typeof period !== "number" || !Number.isInteger(period) || period < 10 || period > 300)
    return null;
  return { algorithm, digits, period } as const;
}

/** Accept either a Base32 seed or a complete TOTP provisioning URI. */
export function parseTotp(raw: string): VaultTotp {
  let candidate = raw.trim();
  let params: Omit<VaultTotp, "secret"> = DEFAULTS;
  if (/^otpauth:\/\//iu.test(candidate)) {
    const parsed = URL.parse(candidate);
    if (!parsed || parsed.hostname.toLowerCase() !== "totp") {
      throw new PacHttpError(400, "invalid_argument", "Invalid otpauth:// TOTP URI.");
    }
    const query = parsed.searchParams;
    const custom = parameters(
      (query.get("algorithm") ?? DEFAULTS.algorithm).toUpperCase().replace("-", ""),
      Number(query.get("digits") ?? DEFAULTS.digits),
      Number(query.get("period") ?? DEFAULTS.period),
    );
    if (!custom)
      throw new PacHttpError(400, "invalid_argument", "Invalid TOTP algorithm, digits or period.");
    params = custom;
    candidate = query.get("secret") ?? "";
  }
  const cleaned = candidate.replace(/[\s-]+/gu, "").toUpperCase();
  if (cleaned.length === 0 || !/^[A-Z2-7]+=*$/u.test(cleaned)) {
    throw new PacHttpError(
      400,
      "invalid_argument",
      "TOTP secret must be a valid Base32 key or otpauth:// URI.",
    );
  }
  const bytes = decodeBase32(cleaned);
  if (bytes.length < 8) {
    throw new PacHttpError(400, "invalid_argument", "TOTP secret is too short.");
  }
  return { secret: cleaned.replace(/=+$/u, ""), ...params };
}

export function normalizeTotpSecret(raw: string): string {
  return parseTotp(raw).secret;
}

export function decodeBase32(input: string): Buffer {
  const cleaned = input.replace(/[\s=-]+/gu, "").toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) {
      throw new PacHttpError(400, "invalid_argument", "Invalid Base32 character in TOTP secret.");
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** The previous server expects only Base32 in totp_enc. Never put the seed in this column. */
export function totpParams(totp: VaultTotp | null | undefined): string | null {
  if (!totp) return null;
  const { algorithm, digits, period } = totp;
  if (algorithm === DEFAULTS.algorithm && digits === DEFAULTS.digits && period === DEFAULTS.period)
    return null;
  return JSON.stringify({ algorithm, digits, period });
}

export function storedTotp(raw: string, params: string | null = null): VaultTotp | null {
  // Early shared vaults encrypted the Bot's entire TOTP object in the seed column.
  const legacy = raw.startsWith("{");
  const json = legacy ? raw : params;
  if (json === null) return { secret: raw, ...DEFAULTS };
  try {
    const value = JSON.parse(json) as Partial<VaultTotp>;
    const secret = legacy ? value.secret : raw;
    const fields = parameters(value.algorithm, value.digits, value.period);
    return fields && secret && /^[A-Z2-7]+$/u.test(secret) ? { secret, ...fields } : null;
  } catch {
    return null;
  }
}

/** Generates the current RFC 6238 TOTP code and seconds remaining. */
export function generateTotp(
  secret: string | VaultTotp,
  nowMs = Date.now(),
  period = 30,
  count = 6,
): { code: string; remainingSeconds: number } {
  const stored =
    typeof secret === "string" ? { secret, algorithm: "SHA1", period, digits: count } : secret;
  const { period: periodSeconds, digits } = stored;
  const key = decodeBase32(stored.secret);
  const epochSeconds = Math.floor(nowMs / 1000);
  const counter = Math.floor(epochSeconds / periodSeconds);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter), 0);
  const digest = NodeCrypto.createHmac(stored.algorithm, key).update(counterBuf).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary =
    ((digest[offset]! & 0x7f) << 24) |
    ((digest[offset + 1]! & 0xff) << 16) |
    ((digest[offset + 2]! & 0xff) << 8) |
    (digest[offset + 3]! & 0xff);
  const mod = 10 ** digits;
  const code = String(binary % mod).padStart(digits, "0");
  const remainingSeconds = periodSeconds - (epochSeconds % periodSeconds);
  return { code, remainingSeconds };
}
