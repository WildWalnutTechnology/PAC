// oxlint-disable effecttsgo/global-date -- The Bot vault uses epoch milliseconds, ACO uses ISO timestamps.
import { isOneTimeCode } from "./requestVault.ts";
import { SecretsStore } from "./store.ts";
import { storedTotp, totpParams, type VaultTotp } from "./totp.ts";
import { vaultAccess, type VaultAccess } from "./homeVaultAccess.ts";
import { sha256 } from "../util.ts";

export { SecretsStore };

interface Item {
  id: string;
  source: "card" | "settings";
  bots: "all" | string[];
  createdAt: number;
  updatedAt: number;
  lastUsedAt?: number;
}
interface Secret extends Item {
  name: string;
  value: string;
  refOnly?: boolean;
  person?: string;
}
interface Place {
  site: string;
  hosts: string[];
  exactHost: boolean;
}
interface Login extends Item, Place {
  username: string;
  password: string;
  totp?: VaultTotp;
}
interface Contents {
  logins: Login[];
  secrets?: Secret[];
  [field: string]: unknown;
}

// The pinned VaultStore funnels the UI, credential cards, MCP references and redactor through
// these synchronous methods. Its provider connections and team members stay private to it.
interface HomeStore {
  version: number;
  unreadable: string | null;
  read(): Contents;
  write(data: Contents): void;
  secretChanged(id: string): void;
  saveSecret(
    input: Pick<Secret, "name" | "value" | "source" | "bots" | "person" | "refOnly">,
  ): unknown;
  create(
    input: Pick<Login, "bots" | "site" | "username" | "source" | "exactHost" | "hosts">,
  ): unknown;
  usableSecret(name: string, bot: string, delivery: "file" | "ref", reader: unknown): Secret | null;
  usableFor(host: string, bots: string | readonly string[]): Login[];
  secretNamesFor(bot: string, reader: unknown): { name: string }[];
  sitesFor(bots: string | readonly string[]): unknown[];
  listSecrets(reader: unknown): Omit<Secret, "value" | "person">[];
  secret(id: string): Secret | null;
  markUsed(id: string): void;
}
interface Helpers {
  normalizeLoginHost(url: string): string | null;
  loginSite(host: string): string;
  vaultNameKey(name: string): string;
  warn(message: string): void;
  access?(bot: string): Promise<VaultAccess>;
}

interface Row {
  id: string;
  kind: "api_key" | "login" | "note";
  name: string;
  url: string | null;
  username: string | null;
  value_enc: Uint8Array;
  totp_enc: Uint8Array | null;
  totp_params: string | null;
  ref_only: number;
  created_at: string;
  updated_at: string;
  last_used_at: string | null;
  source: Item["source"] | null;
  place: string | null;
}

const iso = (time: number) => new Date(time).toISOString();
const personal = (data: Contents) => (data.secrets ?? []).filter((item) => item.person);
const shared = (data: Contents) => [
  ...data.logins,
  ...(data.secrets ?? []).filter((item) => !item.person),
];

export function attachHomeVault<T extends HomeStore>(
  home: T,
  dataDir: string | undefined,
  helpers: Helpers,
): T {
  if (!dataDir) return home;
  const store = new SecretsStore({ dataDir });
  const { db, encrypt, decrypt, recordAccess } = store.homeVaultBackend();
  const readLocal = home.read.bind(home);
  const writeLocal = home.write.bind(home);
  const original = readLocal();
  if (home.unreadable) helpers.warn("The old Bot vault could not be opened. Its files were kept.");

  function insert(item: Secret | Login) {
    const login = "password" in item;
    db.run(
      `INSERT INTO secret (id, kind, name, url, username, value_enc, totp_enc, totp_params, reference_enc,
        scope_kind, scope_id, created_at, updated_at, last_used_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'all', '', ?, ?, ?)`,
      item.id,
      login ? "login" : "api_key",
      login ? item.site : item.name,
      login ? "https://" + item.hosts[0] : null,
      login ? item.username : null,
      login ? encrypt(item.password) : item.refOnly ? new Uint8Array() : encrypt(item.value),
      login && item.totp ? encrypt(item.totp.secret) : null,
      login ? totpParams(item.totp) : null,
      !login && item.refOnly ? encrypt(item.value) : null,
      iso(item.createdAt),
      iso(item.updatedAt),
      item.lastUsedAt === undefined ? null : iso(item.lastUsedAt),
    );
    metadata(item);
  }

  function metadata(item: Login | Secret) {
    const place =
      "password" in item
        ? JSON.stringify({ site: item.site, hosts: item.hosts, exactHost: item.exactHost })
        : null;
    db.run(
      "INSERT OR REPLACE INTO home_vault_item (item_id, source, place) VALUES (?, ?, ?)",
      item.id,
      item.source,
      place,
    );
  }

  // Commit before retiring the old encrypted rows. An interrupted cleanup can retry
  // without reimporting deleted records or rolling back changes made since the commit.
  const legacy = home.unreadable ? [] : shared(original);
  const retired = new Set<Item>();
  db.transaction(() => {
    db.db.exec(`CREATE TABLE IF NOT EXISTS home_vault_import (
      item_id TEXT PRIMARY KEY, fingerprint_enc BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS home_vault_item (
      item_id TEXT PRIMARY KEY REFERENCES secret(id) ON DELETE CASCADE,
      source TEXT NOT NULL, place TEXT
    );
    CREATE TRIGGER IF NOT EXISTS home_vault_reset_place AFTER UPDATE ON secret
    WHEN OLD.url IS NOT NEW.url OR OLD.kind IS NOT NEW.kind
    BEGIN UPDATE home_vault_item SET place = NULL WHERE item_id = NEW.id; END;`);
    for (const item of legacy) {
      // Reading a credential on a previous release changes only its usage timestamp.
      const fingerprint = sha256(JSON.stringify({ ...item, lastUsedAt: undefined }));
      const receipt = db.get<{ fingerprint_enc: Uint8Array }>(
        "SELECT fingerprint_enc FROM home_vault_import WHERE item_id = ?",
        item.id,
      );
      if (receipt) {
        const previous = decrypt(receipt.fingerprint_enc);
        if (previous === fingerprint || previous === sha256(JSON.stringify(item)))
          retired.add(item);
        continue;
      }
      if (db.get("SELECT 1 FROM secret WHERE id = ?", item.id)) continue;
      insert(item);
      db.run("INSERT INTO home_vault_import VALUES (?, ?)", item.id, encrypt(fingerprint));
      retired.add(item);
    }
  });
  if (retired.size < legacy.length)
    helpers.warn("Conflicting Bot vault items were kept in the old encrypted vault.");
  if (retired.size) {
    try {
      writeLocal({
        ...original,
        logins: original.logins.filter((item) => !retired.has(item)),
        secrets: original.secrets?.filter((item) => !retired.has(item)) ?? [],
      });
    } catch {
      helpers.warn("Bot vault cleanup will be retried on the next start.");
    }
  }

  function snapshot() {
    const logins: Login[] = [];
    const secrets: Secret[] = [];
    const keys = new Set<string>();
    for (const row of db.all<Row>(
      `SELECT s.id, kind, name, url, username, value_enc, totp_enc, totp_params, ref_only, created_at,
        updated_at, last_used_at, source, place FROM vault_item s
        LEFT JOIN home_vault_item h ON h.item_id = s.id WHERE scope_kind = 'all'`,
    )) {
      const value = decrypt(row.value_enc);
      const seed = decrypt(row.totp_enc);
      const totp = seed ? storedTotp(seed, row.totp_params) : null;
      if (value === null || (row.totp_enc && !totp)) {
        helpers.warn("A shared vault item could not be decrypted. Its encrypted record was kept.");
        continue;
      }
      const item: Item = {
        id: row.id,
        bots: "all",
        source: row.source ?? "settings",
        createdAt: Date.parse(row.created_at),
        updatedAt: Date.parse(row.updated_at),
        ...(row.last_used_at ? { lastUsedAt: Date.parse(row.last_used_at) } : {}),
      };
      const host = row.kind === "login" && row.url ? helpers.normalizeLoginHost(row.url) : null;
      if (host) {
        const place: Place = row.place
          ? JSON.parse(row.place)
          : { site: helpers.loginSite(host), hosts: [host], exactHost: true };
        logins.push({
          ...item,
          ...place,
          username: row.username ?? "",
          password: value,
          ...(totp ? { totp } : {}),
        });
      } else {
        if (row.kind === "api_key") keys.add(row.id);
        secrets.push({
          ...item,
          name: row.name,
          value,
          ...(row.ref_only ? { refOnly: true } : {}),
        });
      }
    }
    return { logins, secrets, keys };
  }

  const version = db.db.prepare("PRAGMA data_version");
  const generation = () => version.get()!.data_version;
  let cache: ReturnType<typeof snapshot> | undefined;
  let seen: ReturnType<typeof generation>;
  home.read = () => {
    const local = readLocal();
    const current = generation();
    if (!cache || current !== seen) {
      const previous = cache;
      cache = snapshot();
      seen = current;
      home.version++;
      if (previous) {
        const next = new Map(cache.secrets.map((item) => [item.id, item]));
        for (const item of previous.secrets) {
          if (next.get(item.id)?.value !== item.value) home.secretChanged(item.id);
        }
      }
    }
    return { ...local, logins: cache.logins, secrets: [...cache.secrets, ...personal(local)] };
  };

  function update(before: Login | Secret, item: Login | Secret) {
    if (before.lastUsedAt !== item.lastUsedAt && item.lastUsedAt !== undefined) {
      db.run("UPDATE secret SET last_used_at = ? WHERE id = ?", iso(item.lastUsedAt), item.id);
      recordAccess([item.id], { via: "card" });
      return;
    }
    if ("password" in item && "password" in before) {
      const moved = item.hosts[0] !== before.hosts[0];
      db.run(
        `UPDATE secret SET username = ?, value_enc = ?, totp_enc = ?, totp_params = ?, updated_at = ?,
          url = CASE WHEN ? THEN ? ELSE url END WHERE id = ?`,
        item.username,
        encrypt(item.password),
        item.totp ? encrypt(item.totp.secret) : null,
        totpParams(item.totp),
        iso(item.updatedAt),
        moved ? 1 : 0,
        "https://" + item.hosts[0],
        item.id,
      );
    } else if ("value" in item && "value" in before) {
      if (Boolean(item.refOnly) !== Boolean(before.refOnly))
        throw new Error("Cannot change how an existing vault item is delivered.");
      db.run(
        "UPDATE secret SET name = ?, value_enc = ?, reference_enc = ?, updated_at = ? WHERE id = ?",
        item.name,
        item.refOnly ? new Uint8Array() : encrypt(item.value),
        item.refOnly ? encrypt(item.value) : null,
        iso(item.updatedAt),
        item.id,
      );
    } else throw new Error("Invalid Bot vault item change.");
    metadata(item);
  }

  let addingSecret = false;
  home.write = (data) => {
    if (!cache) throw new Error("Read the shared vault before updating it.");
    const before = new Map(shared(cache).map((item) => [item.id, item]));
    const changes = shared(data).flatMap((item) => {
      const old = before.get(item.id);
      before.delete(item.id);
      return old === item ? [] : [{ old, item }];
    });
    if (changes.length || before.size) {
      db.transaction(() => {
        if (seen !== generation())
          throw new Error("The shared vault changed. Retry the operation.");
        for (const { old, item } of changes) {
          if (item.bots !== "all") throw new Error("Choose a restricted scope in PAC settings.");
          if (old && addingSecret)
            throw new Error("The shared vault changed. Retry the operation.");
          if (old) update(old, item);
          else insert(item);
        }
        for (const id of before.keys()) store.remove(id);
      });
      cache = undefined;
    } else {
      // Provider and member changes must never erase a pending migration conflict.
      const pending = readLocal();
      writeLocal({
        ...data,
        logins: pending.logins,
        secrets: [...(pending.secrets ?? []).filter((item) => !item.person), ...personal(data)],
      });
    }
  };

  const saveSecret = home.saveSecret.bind(home);
  const create = home.create.bind(home);
  const usableSecret = home.usableSecret.bind(home);
  const usableFor = home.usableFor.bind(home);
  const access = helpers.access ?? vaultAccess;
  // A second save gets a numbered title. A request for the unsuffixed name
  // must offer both entries rather than silently handing out the older key.
  const cardMatch = (label: string, name: string) => {
    const key = helpers.vaultNameKey;
    if (key(label) === key(name)) return true;
    const suffix = / \(\d+\)$/u.exec(name)?.[0];
    return (
      !!suffix && key(name.slice(0, -suffix.length)) === key(label.slice(0, 80 - suffix.length))
    );
  };
  const matches = (name: string) =>
    home.read().secrets!.filter((item) => !item.person && cardMatch(name, item.name));
  function sharedInput<I extends Pick<Item, "bots" | "source">>(input: I): I {
    if (input.source === "card") return { ...input, bots: "all" };
    if (input.bots !== "all") throw new Error("Choose a restricted scope in PAC settings.");
    return input;
  }
  home.saveSecret = (input) => {
    if (input.person) return saveSecret(input);
    // POST, .env imports and answers to a card do not identify an item. Upstream
    // would replace the first normalized name, including a different site's key.
    // Keep rotations on the explicit update-by-id path.
    const names = new Set(home.read().secrets!.map((item) => helpers.vaultNameKey(item.name)));
    let name = input.name;
    for (let n = 2; names.has(helpers.vaultNameKey(name)); n++) {
      const suffix = " (" + n + ")";
      name = input.name.slice(0, 80 - suffix.length) + suffix;
    }
    // Another process can insert the same name between this check and the
    // upstream read. Forbid that path from becoming an update inside write().
    addingSecret = true;
    try {
      return saveSecret({ ...sharedInput(input), name });
    } finally {
      addingSecret = false;
    }
  };
  home.create = (input) => {
    // Upstream replaces the first matching account. Shared projects can have several.
    const same = home
      .read()
      .logins.filter(
        (login) =>
          login.site === input.site &&
          login.username.toLowerCase() === input.username.toLowerCase() &&
          ((!login.exactHost && !input.exactHost) ||
            login.hosts.some((host) => input.hosts.includes(host))),
      );
    if (same.length > 1) throw new Error("Choose the exact login in the shared vault.");
    return create(sharedInput(input));
  };
  // Synchronous prompt and integration helpers cannot ask the parent for permission.
  // Only private member items may use those shortcuts. Shared inventory is available
  // to authorized agents through pac_vault_list and to people in Vault settings.
  home.secretNamesFor = (bot, reader) => {
    const own = new Set(personal(readLocal()).map((item) => item.id));
    if (!own.size) return [];
    return home
      .listSecrets(reader)
      .filter((item) => own.has(item.id) && (item.bots === "all" || item.bots.includes(bot)))
      .map(({ name, refOnly }) => ({ name, refOnly }));
  };
  home.sitesFor = () => [];
  home.usableFor = () => [];
  home.usableSecret = (name, bot, delivery, reader) => {
    const item = usableSecret(name, bot, delivery, reader);
    return item?.person ? item : null;
  };
  const eligible = (item: Pick<Secret, "name" | "id" | "refOnly">, delivery: "file" | "ref") =>
    cache?.keys.has(item.id) && (delivery === "ref" || !item.refOnly) && !isOneTimeCode(item.name);
  const pacVault = {
    async logins(bot: string, host: string, bots: readonly string[]) {
      return (await access(bot)) === "allow" ? usableFor(host, bots) : [];
    },
    async lookup(name: string, bot: string, delivery: "ref" | "file", reader: unknown) {
      const own = home.usableSecret(name, bot, delivery, reader);
      if (own || !matches(name).length) return { saved: own };
      const permission = await access(bot);
      if (permission === "deny") return { denied: true };
      const same = matches(name);
      const item = usableSecret(name, bot, delivery, reader);
      const saved =
        permission === "allow" &&
        same.length === 1 &&
        item &&
        same[0] === item &&
        eligible(item, delivery)
          ? item
          : null;
      return { saved, local: true, refOnly: same.some((entry) => entry.refOnly) };
    },
    // Keep exact matches on the card even for generic labels (e.g. "API key")
    // that upstream's word matcher discards. Distinguish duplicates without values.
    choices(
      label: string,
      bot: string,
      delivery: "file" | "ref",
      reader: unknown,
      suggestions: { id: string }[] = [],
    ) {
      const offered = home
        .listSecrets(reader)
        .filter((row) => eligible(row, delivery) && cardMatch(label, row.name));
      const exact = offered.map((row) => ({
        id: row.id,
        name: offered.length > 1 ? row.name + " · " + row.id : row.name,
        use: async () => {
          const allowed = await pacVault.mayChoose(row.id, bot, delivery, reader);
          const current = home.secret(row.id);
          if (
            !allowed ||
            !current ||
            current.name !== row.name ||
            current.updatedAt !== row.updatedAt
          )
            throw new Error("Vault item unavailable. Refresh the card.");
          home.markUsed(row.id);
          return { id: row.id, value: current.value };
        },
      }));
      const ids = new Set(exact.map((row) => row.id));
      return [...exact, ...suggestions.filter((row) => !ids.has(row.id))];
    },
    async mayChoose(id: string, bot: string, delivery: "file" | "ref", reader: unknown) {
      const item = home.secret(id);
      if (!item) return false;
      if (item.person) return true;
      // A click on this particular item supplies the approval for an 'ask' decision.
      const permission = await access(bot);
      if (permission !== "ask" && permission !== "allow") return false;
      const current = home.secret(id);
      return (
        !!current &&
        !!eligible(current, delivery) &&
        home.listSecrets(reader).some((row) => row.id === id)
      );
    },
  };
  return Object.assign(home, { pacVault });
}
