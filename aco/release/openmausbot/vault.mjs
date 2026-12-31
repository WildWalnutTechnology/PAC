// Use ACO's own store in the Bot process without another plaintext API or a second copy.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { build } from "vite-plus";

const file = process.argv[2];
let source = NodeFS.readFileSync(file, "utf8");
function patch(hook, replacement) {
  if (source.split(hook).length !== 2) throw new Error("Review OpenMausBot vault hook: " + hook);
  source = source.replace(hook, replacement);
}
const hook =
  "new VaultStore({dataDir:DATA_DIR,secretChanged:item=>mcpServersHost.keyChanged(item)})";
patch(
  hook,
  `attachHomeVault(${hook},process.env.PAC_OMB_VAULT_DIR,{normalizeLoginHost,loginSite,vaultNameKey,warn:console.warn})`,
);
// The native tools don't call PAC's MCP handlers. Check the same grants before
// every automatic read and when a person selects an existing key on a card.
patch(
  "saved=asked2.replace?null:vaultStore.usableSecret(asked2.label,from.id,asked2.delivery,reader),item=saved;if(!asked2.replace&&!item)",
  'pacMatch=asked2.replace?null:await vaultStore.pacVault?.lookup(asked2.label,from.id,asked2.delivery,reader);if(pacMatch?.denied)return{status:403,body:{error:"Vault access is disabled for this bot."}};let saved=pacMatch?pacMatch.saved:asked2.replace?null:vaultStore.usableSecret(asked2.label,from.id,asked2.delivery,reader),item=saved;if(!pacMatch?.local&&!asked2.replace&&!item)',
);
patch(
  'vaultStore.usableSecret(asked2.label,from.id,"ref",reader)!==null',
  '(pacMatch?pacMatch.refOnly:vaultStore.usableSecret(asked2.label,from.id,"ref",reader)!==null)',
);
patch(
  "return fittingChoices(card.label,[...saved,...linked])",
  "const suggestions=fittingChoices(card.label,[...saved,...linked]);return vaultStore.pacVault?.choices(card.label,botId3,card.delivery,deps.vaultReader(threadId),suggestions)??suggestions",
);
// The registry bundle can wrap the member access after the dot.
const grant = source.includes("vaultStore.\nupdateSecret(")
  ? 'one.bots!=="all"&&!one.bots.includes(botId3)&&vaultStore.\nupdateSecret'
  : 'one.bots!=="all"&&!one.bots.includes(botId3)&&vaultStore.updateSecret';
patch(
  grant,
  'if(vaultStore.pacVault&&!await vaultStore.pacVault.mayChoose(one.id,botId3,card.delivery,deps.vaultReader(threadId)))throw new Error("Vault item unavailable.");' +
    grant,
);
// The upstream collector runs again after refreshing providers on a miss.
patch("collect4=()=>[...this.store.usableFor", "collect4=async()=>[...this.store.usableFor");
patch("found2=collect4();if(found2.length)", "found2=await collect4();if(found2.length)");
patch(
  "this.store.usableFor(pageHost,bots).map(",
  "(this.store.pacVault?await this.store.pacVault.logins(botId3,pageHost,bots):this.store.usableFor(pageHost,bots)).map(",
);
// Existing ACO ids are 12 random bytes in base64url. Keep the upstream per-server grants.
patch('|linked-[0-9a-f]{32}"', '|linked-[0-9a-f]{32}|[A-Za-z0-9_-]{16}(?![A-Za-z0-9_-])"');
const result = await build({
  configFile: false,
  logLevel: "error",
  build: {
    ssr: NodeURL.fileURLToPath(new URL("../../runtime/src/secrets/homeVault.ts", import.meta.url)),
    write: false,
    minify: false,
  },
  ssr: { noExternal: true },
});
const [bundle] = result.output;
if (
  result.output.length !== 1 ||
  bundle.type !== "chunk" ||
  bundle.imports.some((name) => !name.startsWith("node:"))
)
  throw new Error("The Bot vault adapter must be a single standalone module.");
NodeFS.writeFileSync(NodePath.join(NodePath.dirname(file), "pac-vault.mjs"), bundle.code);
NodeFS.writeFileSync(file, source + '\nimport { attachHomeVault } from "./pac-vault.mjs";\n');
