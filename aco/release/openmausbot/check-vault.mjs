// Exercise the actual pinned VaultStore and its encrypted file during staging. Its internal
// methods are not part of a stable npm API, so a build must detect incompatible changes.
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const dist = NodePath.resolve(process.argv[2]);
const source = NodeFS.readFileSync(NodePath.join(dist, "index.js"), "utf8");
const load = (file) => import(NodeURL.pathToFileURL(NodePath.join(dist, file)).href);
const chunk = (symbol) => {
  const path = source.match(
    new RegExp("import\\{[^}]*\\b" + symbol + '\\b[^}]*\\}from"(\\./chunk-[A-Z0-9]+\\.js)"'),
  )?.[1];
  if (!path) throw new Error("Review the OpenMausBot import of " + symbol);
  return load(path);
};

const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "aco-bot-vault-"));
try {
  process.env.HOME = dir;
  const dataDir = NodePath.join(dir, "home");
  process.env.OMB_DATA_DIR = dataDir;
  const { VaultStore, HeldSecrets } = await chunk("VaultStore");
  const helpers = await chunk("vaultNameKey");
  const { SecretsStore, attachHomeVault } = await load("pac-vault.mjs");
  const local = () => new VaultStore({ dataDir });
  let permission = "allow";
  const warnings = [];
  const open = () =>
    attachHomeVault(local(), dir, {
      ...helpers,
      warn: (message) => warnings.push(message),
      access: async (bot) => (bot === "two" ? permission : "deny"),
    });
  const old = local();
  const card = { name: "Example", value: "first-fixture", source: "card", bots: ["one"] };
  const reader = { person: null, team: true };
  const legacy = old.saveSecret(card);
  const ref = old.saveSecret({ ...card, name: "MCP", value: "ref-fixture", refOnly: true });
  const fixtureValue = "login-fixture";
  // RFC 6238, Appendix B. This public test vector must produce 94287082 at 59 s.
  const rfc6238Example = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
  const login = old.create({
    site: "example.com",
    hosts: ["login.example.com", "sso.example.com"],
    exactHost: true,
    username: "test",
    password: fixtureValue,
    bots: ["one"],
    source: "card",
    totp: { secret: rfc6238Example, algorithm: "SHA1", digits: 8, period: 30 },
  });
  old.setOnePasswordToken("provider-fixture");
  const originalFile = NodePath.join(dataDir, "logins.json.enc");
  const original = NodeFS.readFileSync(originalFile);
  const cli = new SecretsStore({ dataDir: dir });
  const bot = open();
  NodeAssert.equal(local().listSecrets(reader).length, 0);
  NodeAssert.equal(bot.onePasswordToken(), "provider-fixture");
  NodeAssert.equal(cli.list().length, 3);
  NodeAssert.equal(cli.reveal(login.id, "all", { nowMs: 59000 }).totpCode, "94287082");
  NodeAssert.equal((await bot.pacVault.logins("two", "sso.example.com", ["two"]))[0].id, login.id);
  NodeAssert.equal((await bot.pacVault.logins("two", "other.example.com", ["two"])).length, 0);
  NodeAssert.deepEqual(await bot.pacVault.logins("one", "sso.example.com", ["one"]), []);
  NodeAssert.deepEqual(bot.sitesFor("one"), []);
  NodeAssert.deepEqual(bot.secretNamesFor("one", reader), []);
  bot.update(login.id, { username: "test" });
  NodeAssert.equal(cli.reveal(login.id, "all", { nowMs: 59000 }).totpCode, "94287082");
  const backend = cli.homeVaultBackend();
  NodeAssert.equal(
    backend.decrypt(backend.db.get("SELECT totp_enc FROM secret WHERE id = ?", login.id).totp_enc),
    rfc6238Example,
  );
  const duplicate = cli.create({
    kind: "login",
    name: "Second account",
    username: "test",
    url: "https://login.example.com",
    value: "other-fixture",
  });
  NodeAssert.throws(() => bot.create({ ...login, password: "replacement" }), /exact login/);
  NodeAssert.equal(cli.reveal(login.id).value, fixtureValue);
  cli.remove(duplicate.id);
  NodeAssert.throws(() => bot.saveSecret({ ...card, source: "settings" }), /restricted scope/);
  NodeAssert.throws(() => cli.reveal(ref.id), /secretRef/);
  const scope = { projectId: "another-project", botId: null };
  const request = {
    ...scope,
    threadId: "cli",
    requestNamespace: "fixture",
    requestKey: "reference",
    label: ref.name,
    reason: "Check an imported Bot reference",
  };
  NodeAssert.equal(cli.lookupDelivery(scope, { ...request, delivery: "file" }), undefined);
  const result = cli.lookupDelivery(scope, { ...request, delivery: "secretRef" });
  NodeAssert.equal(result?.kind, "fresh");
  NodeAssert.equal(result.value, "ref-fixture");
  NodeAssert.equal(bot.usableSecret("MCP", "two", "file", reader), null);
  const lookup = (name, delivery) => bot.pacVault.lookup(name, "two", delivery, reader);
  NodeAssert.equal(bot.usableSecret("Example", "two", "file", reader), null);
  NodeAssert.equal((await lookup("MCP", "ref")).saved.value, "ref-fixture");
  NodeAssert.equal((await lookup("MCP", "file")).saved, null);
  const separate = bot.saveSecret({ ...card, name: "MCP", value: "file-only-fixture" });
  NodeAssert.notEqual(separate.id, ref.id);
  NodeAssert.equal(cli.reveal(separate.id).value, "file-only-fixture");
  NodeAssert.throws(() => cli.reveal(ref.id), /secretRef/);
  cli.remove(separate.id);
  const production = cli.create({
    kind: "api_key",
    name: "Service-Key",
    url: "https://prod.example.org",
    envVar: "SERVICE_KEY",
    value: "production-fixture",
  });
  const added = bot.saveSecret({
    source: "settings",
    bots: "all",
    name: "SERVICE_KEY",
    value: "new-fixture",
  });
  NodeAssert.notEqual(added.id, production.id);
  NodeAssert.equal(cli.environmentFor(scope).SERVICE_KEY, "production-fixture");
  NodeAssert.equal(cli.reveal(added.id).value, "new-fixture");
  NodeAssert.equal((await lookup("SERVICE_KEY", "file")).saved, null);
  NodeAssert.equal(bot.pacVault.choices("SERVICE_KEY", "two", "file", reader).length, 2);
  cli.remove(added.id);
  cli.remove(production.id);
  bot.updateSecret(legacy.id, { value: "new-fixture" });
  NodeAssert.equal(cli.reveal(legacy.id).value, "new-fixture");
  const scrubber = new HeldSecrets(bot);
  NodeAssert.ok(!scrubber.scrub("new-fixture", "two").includes("new-fixture"));
  cli.update(legacy.id, { value: "rotated-fixture" });
  NodeAssert.equal((await lookup("Example", "file")).saved.value, "rotated-fixture");
  NodeAssert.ok(!scrubber.scrub("rotated-fixture", "two").includes("rotated-fixture"));
  bot.markUsed(legacy.id);
  NodeAssert.equal(cli.accessLog(legacy.id).length, 1);
  const note = cli.create({ kind: "note", name: "Note", value: "note-fixture" });
  const besideNote = bot.saveSecret({ ...card, name: "Note" });
  NodeAssert.notEqual(besideNote.id, note.id);
  cli.remove(besideNote.id);
  NodeAssert.equal(cli.reveal(note.id).value, "note-fixture");
  permission = "ask";
  NodeAssert.equal((await lookup("Example", "file")).saved, null);
  const [choice] = bot.pacVault.choices("Example", "two", "file", reader);
  permission = "deny";
  NodeAssert.equal((await lookup("Example", "file")).denied, true);
  await NodeAssert.rejects(choice.use());
  permission = "allow";
  cli.create({ kind: "api_key", name: "Example", value: "duplicate-fixture" });
  NodeAssert.equal((await lookup("Example", "file")).saved, null);
  const choices = bot.pacVault.choices("Example", "two", "file", reader);
  NodeAssert.equal(new Set(choices.map((c) => c.name)).size, 2);
  NodeAssert.equal((await choices.find((c) => c.id === legacy.id).use()).value, "rotated-fixture");
  cli.remove(legacy.id);
  NodeAssert.equal(bot.secret(legacy.id), null);
  // Simulate a crash after SQLite committed, followed by a write from the old version.
  NodeFS.writeFileSync(originalFile, original);
  local().markUsed(legacy.id);
  const afterRollback = local().saveSecret({ ...card, name: "Added on previous release" });
  const restarted = open();
  NodeAssert.equal(cli.reveal(afterRollback.id).value, card.value);
  NodeAssert.equal(restarted.secret(legacy.id), null);
  NodeAssert.equal(cli.list().length, 5);
  NodeAssert.equal(local().listSecrets(reader).length, 0);
  NodeAssert.equal(warnings.length, 0);
  NodeAssert.ok(!JSON.stringify(cli.list()).includes("fixture"));
  NodeFS.writeFileSync(originalFile, original);
  local().updateSecret(ref.id, { value: "changed-fixture" });
  const conflict = local().saveSecret({ ...card, name: "Still imported" });
  const recovered = open();
  NodeAssert.equal(recovered.secret(conflict.id).value, card.value);
  NodeAssert.ok(warnings.length);
  recovered.setOnePasswordToken("updated-provider");
  NodeAssert.equal(local().listSecrets(reader).length, 1);
  NodeAssert.equal(local().secret(ref.id).value, "changed-fixture");
  NodeAssert.equal(restarted.secret(ref.id).value, "ref-fixture");
  cli.close();
} finally {
  NodeFS.rmSync(dir, { recursive: true, force: true });
}
