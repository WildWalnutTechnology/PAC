// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- Key file and AES-GCM, outside Effect.
/**
 * 08 · 连接器的凭据: header values of HTTP servers, environment of command-line servers and OAuth
 * tokens. AES-256-GCM in the toolkit database, keyed by `connectors.key` (0600) in the toolkit's
 * data directory. Separate from the 密码箱 (secrets/): nothing here is listed, revealed to Agents
 * or put into a Harness environment. It replaces OpenViking's privacy store.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { PacDb } from "../store/sqlite.ts";

export const CONNECTOR_SECRETS_MIGRATION = `
  CREATE TABLE connector_secret (
    category TEXT NOT NULL, key TEXT NOT NULL, value_enc BLOB NOT NULL, updated_at TEXT NOT NULL,
    PRIMARY KEY (category, key)
  );
`;

/** What the connector code needs from a credential store (OpenViking's privacy API had the same shape). */
export interface CredentialStore {
  put(category: string, key: string, values: Record<string, string>): Promise<void>;
  /** The stored values, or {} when there are none. */
  get(category: string, key: string): Promise<Record<string, string>>;
  delete(category: string, key: string): Promise<void>;
}

const KEY_FILE = "connectors.key";

function loadKey(dataDir: string): Buffer {
  const file = NodePath.join(dataDir, KEY_FILE);
  try {
    const key = NodeFS.readFileSync(file);
    if (key.length === 32) return key;
  } catch {
    // first start
  }
  const key = NodeCrypto.randomBytes(32);
  NodeFS.mkdirSync(dataDir, { recursive: true });
  try {
    // "wx": two runtimes never race each other into different keys.
    NodeFS.writeFileSync(file, key, { mode: 0o600, flag: "wx" });
  } catch {
    const existing = NodeFS.readFileSync(file);
    if (existing.length === 32) return existing;
    throw new Error(
      `${KEY_FILE} is damaged; move it away to start over (connector credentials are lost).`,
    );
  }
  NodeFS.chmodSync(file, 0o600);
  return key;
}

interface SecretRow {
  value_enc: Uint8Array;
}

export class ConnectorSecrets implements CredentialStore {
  private readonly db: PacDb;
  private readonly key: Buffer;
  private readonly now: () => number;
  private readonly onUndecryptable: ((key: string) => void) | undefined;
  private readonly undecryptable = new Set<string>();

  constructor(options: {
    db: PacDb;
    dataDir: string;
    now?: () => number;
    /** Told once per entry that no longer decrypts (a lost or replaced `connectors.key`). */
    onUndecryptable?: (key: string) => void;
  }) {
    this.db = options.db;
    this.onUndecryptable = options.onUndecryptable;
    this.key = loadKey(options.dataDir);
    this.now = options.now ?? Date.now;
  }

  private encrypt(value: string): Uint8Array {
    const iv = NodeCrypto.randomBytes(12);
    const cipher = NodeCrypto.createCipheriv("aes-256-gcm", this.key, iv);
    const body = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]);
  }

  private decrypt(data: Uint8Array): string {
    const buffer = Buffer.from(data);
    const decipher = NodeCrypto.createDecipheriv("aes-256-gcm", this.key, buffer.subarray(0, 12));
    decipher.setAuthTag(buffer.subarray(12, 28));
    return Buffer.concat([decipher.update(buffer.subarray(28)), decipher.final()]).toString("utf8");
  }

  putSync(category: string, key: string, values: Record<string, string>) {
    this.db.run(
      `INSERT INTO connector_secret (category, key, value_enc, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (category, key) DO UPDATE SET value_enc = excluded.value_enc, updated_at = excluded.updated_at`,
      category,
      key,
      this.encrypt(JSON.stringify(values)),
      new Date(this.now()).toISOString(),
    );
  }

  getSync(category: string, key: string): Record<string, string> {
    const row = this.db.get<SecretRow>(
      "SELECT value_enc FROM connector_secret WHERE category = ? AND key = ?",
      category,
      key,
    );
    if (!row) return {};
    try {
      const parsed = JSON.parse(this.decrypt(row.value_enc)) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
      return Object.fromEntries(
        Object.entries(parsed as Record<string, unknown>).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      );
    } catch {
      // A different key (the data dir was copied without connectors.key): treat as missing.
      const id = `${category}/${key}`;
      if (!this.undecryptable.has(id)) {
        this.undecryptable.add(id);
        this.onUndecryptable?.(key);
      }
      return {};
    }
  }

  async put(category: string, key: string, values: Record<string, string>) {
    this.putSync(category, key, values);
  }

  async get(category: string, key: string) {
    return this.getSync(category, key);
  }

  async delete(category: string, key: string) {
    this.db.run("DELETE FROM connector_secret WHERE category = ? AND key = ?", category, key);
  }
}
