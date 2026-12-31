// Let Bots run the Claude models of ACO's own manifest. Upstream's list can lag behind it.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

const dir = NodePath.dirname(process.argv[2]);
const hooks = [
  [
    "current(){return this.diskChecked||this.loadDiskCache(),this.manifest}",
    "current(){return this.diskChecked||this.loadDiskCache(),pacClaudeModels().merge(this.manifest)}",
  ],
  // Runs hourly and whenever someone opens the model list. Listeners rebuild the saved lists.
  [
    "refresh(options={}){return this.fetchDisabled?",
    "refresh(options={}){if(pacClaudeModels().changed())for(const listener of this.listeners)try{listener()}catch{}return this.fetchDisabled?",
  ],
];
const files = NodeFS.readdirSync(dir)
  .filter((name) => name.endsWith(".js"))
  .map((name) => NodePath.join(dir, name))
  .filter((name) => NodeFS.readFileSync(name, "utf8").includes(hooks[0][0]));
if (files.length !== 1) throw new Error("Review OpenMausBot model manifest hook");
let source = NodeFS.readFileSync(files[0], "utf8");
for (const [hook, replacement] of hooks) {
  if (source.split(hook).length !== 2) throw new Error("Unexpected OpenMausBot hook: " + hook);
  source = source.replace(hook, () => replacement);
}
const helper = new URL("../../runtime/src/bots/claudeModels.ts", import.meta.url);
const bundled = new URL("../../server/src/provider/model-manifest.json", import.meta.url);
NodeFS.writeFileSync(
  NodePath.join(dir, "pac-claude-models.mjs"),
  NodeModule.stripTypeScriptTypes(NodeFS.readFileSync(helper, "utf8")),
);
NodeFS.copyFileSync(bundled, NodePath.join(dir, "pac-model-manifest.json"));
NodeFS.writeFileSync(
  files[0],
  source +
    `
import { claudeModels } from "./pac-claude-models.mjs";
import { fileURLToPath as pacFilePath } from "node:url";
function pacClaudeModels() {
  return (pacClaudeModels.value ??= claudeModels(
    process.env.PAC_OMB_PACLI_STATE,
    pacFilePath(new URL("./pac-model-manifest.json", import.meta.url)),
    process.env.PAC_MODEL_MANIFEST_URL,
  ));
}
`,
);
