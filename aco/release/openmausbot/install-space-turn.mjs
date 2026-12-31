import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
const file = process.argv[2];
let source = NodeFS.readFileSync(file, "utf8");
function patch(anchor, replacement) {
  if (source.split(anchor).length !== 2) throw new Error("Review Space turn hook " + anchor);
  source = source.replace(anchor, () => replacement);
}

// Only the direct turn path. Room prompts and the Bot profile stay unchanged.
// Drivers consume either the full system message or the stable/volatile pair.
// The native agents bridge can hand work to other Bots without a PAC plan.
// Leave the PAC MCP server and normal private conversations intact.
const start =
  "let sessionConfig=sessionConfigFor(bot,instance.driverKind,model4,effort),plannedConfig=";
patch(
  start,
  "const pacSpaceTurn=await pacSpaceContext(bot.id,threadId);if(pacSpaceTurn.supervisor)agentsMounted=false;" +
    start,
);
patch(
  "let recallConversations=commsDepth===0",
  "let recallConversations=!pacSpaceTurn.supervisor&&commsDepth===0",
);
patch("system:prompt.text,systemStable:", "system:prompt.text+pacSpaceTurn.text,systemStable:");
patch(
  "systemVolatile:prompt.volatile,systemRoster:",
  "systemVolatile:prompt.volatile+pacSpaceTurn.text,systemRoster:",
);
NodeFS.copyFileSync(
  new URL("./space-turn.mjs", import.meta.url),
  NodePath.join(NodePath.dirname(file), "pac-space-turn.mjs"),
);
NodeFS.writeFileSync(
  file,
  source + '\nimport {spaceTurn as pacSpaceContext} from "./pac-space-turn.mjs";\n',
);
