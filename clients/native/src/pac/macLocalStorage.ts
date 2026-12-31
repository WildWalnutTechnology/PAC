// oxlint-disable effecttsgo/node-builtin-import -- This backend runs before the Effect runtime reads its config.
/**
 * PAC on macOS keeps secrets in a local key file instead of the login Keychain, so
 * startup never waits on a Keychain authorization prompt.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { PAC_HOME_DIRECTORY_NAME } from "./product.ts";

const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const MAGIC = Buffer.from("PAC1", "ascii");
const KEY_FILE_NAME = "storage-key";

export interface MacLocalKeyStore {
  readonly keyPath: string;
  readonly checkAvailability: () => void;
  readonly encryptString: (value: string) => Uint8Array;
  readonly decryptString: (value: Uint8Array) => string;
}

const errorCode = (error: unknown): string | undefined =>
  typeof error === "object" && error !== null && "code" in error
    ? String((error as NodeJS.ErrnoException).code)
    : undefined;

const readKeyFile = (keyPath: string): Buffer => {
  const key = NodeFS.readFileSync(keyPath);
  if (key.length !== KEY_BYTES) {
    throw new Error(`${keyPath} is not a ${KEY_BYTES}-byte PAC storage key.`);
  }
  return key;
};

export function resolveMacLocalStorageDirectory(env: NodeJS.ProcessEnv = process.env): string {
  const home = env.T3CODE_HOME?.trim() || NodePath.join(NodeOS.homedir(), PAC_HOME_DIRECTORY_NAME);
  return NodePath.join(home, "userdata", "pac");
}

export function createMacLocalKeyStore(directory: string): MacLocalKeyStore {
  const keyPath = NodePath.join(directory, KEY_FILE_NAME);
  let cached: Buffer | null = null;

  const loadKey = (): Buffer => {
    if (cached !== null) return cached;
    try {
      cached = readKeyFile(keyPath);
      return cached;
    } catch (error) {
      if (errorCode(error) !== "ENOENT") throw error;
    }
    NodeFS.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const generated = NodeCrypto.randomBytes(KEY_BYTES);
    try {
      NodeFS.writeFileSync(keyPath, generated, { flag: "wx", mode: 0o600 });
      cached = generated;
      return cached;
    } catch (error) {
      if (errorCode(error) !== "EEXIST") throw error;
    }
    cached = readKeyFile(keyPath);
    return cached;
  };

  const seal = (key: Buffer, value: string): Uint8Array => {
    const iv = NodeCrypto.randomBytes(IV_BYTES);
    const cipher = NodeCrypto.createCipheriv("aes-256-gcm", key, iv);
    const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    return Buffer.concat([MAGIC, iv, cipher.getAuthTag(), ciphertext]);
  };

  const open = (key: Buffer, value: Uint8Array): string => {
    const sealed = Buffer.from(value);
    if (
      sealed.length < MAGIC.length + IV_BYTES + TAG_BYTES ||
      !sealed.subarray(0, MAGIC.length).equals(MAGIC)
    ) {
      throw new Error("Sealed value is not a PAC local storage record.");
    }
    let offset = MAGIC.length;
    const iv = sealed.subarray(offset, offset + IV_BYTES);
    offset += IV_BYTES;
    const tag = sealed.subarray(offset, offset + TAG_BYTES);
    offset += TAG_BYTES;
    const decipher = NodeCrypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(sealed.subarray(offset)), decipher.final()]).toString(
      "utf8",
    );
  };

  return {
    keyPath,
    checkAvailability: () => {
      loadKey();
    },
    encryptString: (value) => seal(loadKey(), value),
    decryptString: (value) => open(loadKey(), value),
  };
}
