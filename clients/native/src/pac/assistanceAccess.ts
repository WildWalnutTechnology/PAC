// oxlint-disable effecttsgo/node-builtin-import -- Main-process key derivation and atomic, bounded credential file replacement.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import {
  ASSISTANCE_FAVORITE_LIMIT,
  type PacAssistanceFavorite,
  type PacAssistanceFavorites,
  type PacAssistanceRequest,
  type PacAssistanceSettings,
  isAssistanceDeviceCode,
  isAssistanceName,
  isAssistancePasscode,
  isScreenTargetId,
  normalizeAssistanceContact,
} from "@t3tools/pac-contracts";
import {
  assistanceFields,
  assistanceSettingsRequest,
  assistanceToken,
} from "./assistanceProtocol.ts";

interface Deps {
  readonly rootDirectory: string;
  readonly account: () => string | null;
  readonly localDeviceId: () => string | undefined;
  readonly encrypt: (value: string) => Promise<Uint8Array | null>;
  readonly decrypt: (sealed: Uint8Array) => Promise<string | null>;
}

type HostAccess = NonNullable<Extract<PacAssistanceRequest, { action: "create" }>["access"]>;
interface Setting {
  readonly revision: string;
  readonly access: HostAccess;
}

const refused = () => new Error("Assistance unavailable.");
const digest = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("hex");
export const assistanceDeviceCode = (deviceId: string) =>
  digest("pac-assistance-device-v1:" + deviceId)
    .slice(0, 16)
    .toUpperCase();

const pbkdf2 = NodeUtil.promisify(NodeCrypto.pbkdf2);

/** Both ends derive locally. The passcode never enters a file, network request or session. */
export async function fixedAssistanceAccess(code: string, passcode: string) {
  if (!isAssistanceDeviceCode(code) || !isAssistancePasscode(passcode)) throw refused();
  const bytes = Buffer.from(passcode, "ascii");
  try {
    const key = await pbkdf2(bytes, "pac-assistance-passcode-v1:" + code, 600_000, 32, "sha256");
    const verifier = key.toString("hex");
    key.fill(0);
    return { type: "fixed" as const, verifier };
  } catch {
    throw refused();
  } finally {
    bytes.fill(0);
  }
}

const maxSize = 8192;

function readFile(file: string) {
  const stat = NodeFS.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile() || stat.size === 0 || stat.size > maxSize) throw refused();
  return NodeFS.readFileSync(file);
}

function replace(file: string, sealed: Uint8Array) {
  NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + "." + NodeCrypto.randomUUID();
  const fd = NodeFS.openSync(tmp, "wx", 0o600);
  try {
    try {
      NodeFS.writeFileSync(fd, sealed);
    } finally {
      NodeFS.closeSync(fd);
    }
    NodeFS.renameSync(tmp, file);
  } catch {
    NodeFS.unlinkSync(tmp);
    throw refused();
  }
}

function parse(value: unknown, account: string, deviceId: string): Setting {
  if (
    !assistanceFields(value, "version", "account", "deviceId", "revision", "access") ||
    value.version !== 1 ||
    value.account !== account ||
    value.deviceId !== deviceId ||
    !assistanceToken(value.revision)
  )
    throw refused();
  const { revision, access } = value;
  if (
    assistanceFields(access, "type", "verifier") &&
    access.type === "fixed" &&
    typeof access.verifier === "string" &&
    /^[0-9a-f]{64}$/u.test(access.verifier)
  )
    return { revision, access: { type: "fixed", verifier: access.verifier } };
  if (assistanceFields(access, "type", "email") && access.type === "contact") {
    const email = normalizeAssistanceContact(access.email);
    if (email && email === access.email) return { revision, access: { type: "contact", email } };
  }
  throw refused();
}

function visible(setting: Setting | null, code: string): PacAssistanceSettings {
  if (!setting) return null;
  const { revision, access } = setting;
  return { revision, code, access: access.type === "contact" ? access : { type: "fixed" } };
}

function favorite(value: unknown): value is PacAssistanceFavorite {
  return (
    assistanceFields(value, "code", "name") &&
    isAssistanceDeviceCode(value.code) &&
    isAssistanceName(value.name)
  );
}

function parseFavorites(value: unknown, account: string): PacAssistanceFavorites {
  if (
    !assistanceFields(value, "version", "account", "revision", "items") ||
    value.version !== 1 ||
    value.account !== account ||
    !assistanceToken(value.revision) ||
    !Array.isArray(value.items) ||
    value.items.length > ASSISTANCE_FAVORITE_LIMIT ||
    !value.items.every(favorite) ||
    new Set(value.items.map((item) => item.code)).size !== value.items.length
  )
    throw refused();
  return { revision: value.revision, items: value.items };
}

/** Only a saved revision may be presented for one new host invitation. No auto-approval. */
export function makeAssistanceAccess(deps: Deps) {
  async function record(deviceId: string | null, trusted: () => boolean) {
    const account = normalizeAssistanceContact(deps.account());
    if (!account || (deviceId !== null && !isScreenTargetId(deviceId))) throw refused();
    const check = () => {
      if (
        !trusted() ||
        (deviceId !== null && deviceId !== deps.localDeviceId()) ||
        account !== normalizeAssistanceContact(deps.account())
      )
        throw refused();
    };
    check();
    const key = digest(
      JSON.stringify(
        deviceId === null
          ? ["pac-assistance-favorites-v1", account]
          : ["pac-assistance-v1", account, deviceId],
      ),
    );
    const file = NodePath.join(deps.rootDirectory, "assistance-" + key + ".bin");
    const previous = readFile(file);
    // Recheck the exact ciphertext and the live IPC owner after async safeStorage or PBKDF2.
    // There is no await between the final check and the atomic rename or unlink.
    const current = () => {
      check();
      const now = readFile(file);
      if (previous ? !now?.equals(previous) : now !== null) throw refused();
    };
    let value: unknown;
    if (previous) {
      const opened = await deps.decrypt(previous);
      current();
      if (!opened || opened.length > maxSize) throw refused();
      value = JSON.parse(opened);
    }
    const write = async (data: Record<string, unknown>) => {
      const sealed = await deps.encrypt(JSON.stringify({ version: 1, account, ...data }));
      if (!sealed?.byteLength || sealed.byteLength > maxSize) throw refused();
      current();
      replace(file, sealed);
    };
    return { file, account, value, current, write };
  }
  async function load(deviceId: string, trusted: () => boolean) {
    const storage = await record(deviceId, trusted);
    const setting =
      storage.value === undefined ? null : parse(storage.value, storage.account, deviceId);
    return { ...storage, code: assistanceDeviceCode(deviceId), setting };
  }
  return {
    // Helpers need no local host registration. A favorite only fills the request form.
    async favorites(raw: unknown, trusted: () => boolean): Promise<PacAssistanceFavorites> {
      try {
        const listing = assistanceFields(raw, "action") && raw.action === "list";
        const removing =
          assistanceFields(raw, "action", "revision", "code") && raw.action === "remove";
        const saving =
          assistanceFields(raw, "action", "revision", "code", "name") && raw.action === "save";
        if (!listing && !removing && !saving) throw refused();
        const storage = await record(null, trusted);
        storage.current();
        const book =
          storage.value === undefined
            ? { revision: null, items: [] }
            : parseFavorites(storage.value, storage.account);
        if (listing) return book;
        if (!isAssistanceDeviceCode(raw.code) || raw.revision !== book.revision) throw refused();
        const items = book.items.filter((item) => item.code !== raw.code);
        if (removing) {
          if (items.length === book.items.length) throw refused();
          if (items.length === 0) {
            NodeFS.unlinkSync(storage.file);
            return { revision: null, items };
          }
        } else {
          if (!isAssistanceName(raw.name) || items.length >= ASSISTANCE_FAVORITE_LIMIT)
            throw refused();
          items.unshift({ code: raw.code, name: raw.name });
        }
        const revision = NodeCrypto.randomBytes(32).toString("base64url");
        await storage.write({ revision, items });
        return { revision, items };
      } catch {
        throw refused();
      }
    },
    async settings(raw: unknown, trusted: () => boolean): Promise<PacAssistanceSettings> {
      try {
        const input = assistanceSettingsRequest(raw);
        if (!input) throw refused();
        const { deviceId } = input;
        const { file, code, setting, current, write } = await load(deviceId, trusted);
        current();
        if (input.action === "read") return visible(setting, code);
        if (input.revision !== (setting?.revision ?? null)) throw refused();
        if (input.action === "forget") {
          NodeFS.unlinkSync(file);
          return null;
        }
        const access =
          input.access.type === "contact"
            ? input.access
            : await fixedAssistanceAccess(code, input.access.passcode);
        current();
        const revision = NodeCrypto.randomBytes(32).toString("base64url");
        const next = { revision, access };
        await write({ deviceId, ...next });
        return visible(next, code);
      } catch {
        throw refused();
      }
    },
    async forHost(deviceId: string, revision: string, trusted: () => boolean): Promise<HostAccess> {
      try {
        const { setting, current } = await load(deviceId, trusted);
        current();
        if (!setting || setting.revision !== revision) throw refused();
        return setting.access;
      } catch {
        throw refused();
      }
    },
  };
}
