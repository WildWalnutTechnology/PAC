// Extend only the live registry. A partial config.instances replaces the built-in fleet.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

const file = process.argv[2];
let source = NodeFS.readFileSync(file, "utf8");
function patch(hook, replacement) {
  if (source.split(hook).length !== 2) throw new Error("Unexpected OpenMausBot hook: " + hook);
  source = source.replace(hook, replacement);
}

patch(
  "providerConfigs=()=>hostedModels?hostedModels.configs():instanceConfigs(cfg)",
  "pacliPath=pacliRead(),providerConfigs=()=>hostedModels?hostedModels.configs():pacliRegistry(instanceConfigs(cfg),pacliPath)",
);
patch(
  "async function describeInstances(){",
  "async function describeInstances(){await pacliSync();",
);
patch(
  "async function persistProviderInstance(instanceId,instances){",
  'async function persistProviderInstance(instanceId,instances){if(instanceId==="pacli")throw Object.assign(new Error("Pacli is managed by PAC"),{status:409});',
);
const helper = new URL("../../runtime/src/bots/pacli.ts", import.meta.url);
NodeFS.writeFileSync(
  NodePath.join(NodePath.dirname(file), "pacli.mjs"),
  NodeModule.stripTypeScriptTypes(NodeFS.readFileSync(helper, "utf8")),
);
NodeFS.writeFileSync(
  file,
  source +
    `
import { pacliExecutable, pacliRegistry } from "./pacli.mjs";
function pacliRead() {
  return pacliExecutable(process.env.HOME, process.env.PAC_OMB_PACLI_STATE);
}
async function pacliSync() {
  if (hostedModels || !process.env.PAC_OMB_PACLI_STATE) return;
  if (pacliSync.pending) return pacliSync.pending;
  if (providerConfigBusy || providerFleetReloading) return;
  const next = pacliRead();
  const active = registry.get("pacli");
  const expected = next && !Object.hasOwn(cfg.instances ?? {}, "pacli");
  if (next === pacliPath && Boolean(expected) === Boolean(active)) return;
  const before = engineLaunches(providerConfigs());
  // A failed first load has a config but no live engine. Allow a retry.
  if (!active) delete before.pacli;
  providerConfigBusy = true;
  pacliPath = next;
  pacliSync.pending = reloadProviders(before).finally(() => {
    providerConfigBusy = false;
    pacliSync.pending = undefined;
  });
  return pacliSync.pending;
}
`,
);
