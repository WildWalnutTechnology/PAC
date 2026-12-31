// oxlint-disable effecttsgo/node-builtin-import -- Local desktop build step.
import * as NodePath from "node:path";
import { stagePacBotUi } from "./desktop-product.ts";

const repo = NodePath.resolve(import.meta.dirname, "../..");
if (!stagePacBotUi(repo, NodePath.join(repo, "node_modules/.cache/pac-desktop"))) {
  throw new Error("Initialize clients/openmausbot/upstream before staging the Bot UI.");
}
