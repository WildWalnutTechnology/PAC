// oxlint-disable effecttsgo/node-builtin-import -- Standalone CLI without workspace dependencies or Effect.
/**
 * pacli: ACO's own coding agent, built on Pi. Pi runs the agent (terminal, print, JSON and RPC
 * modes); pacli adds PAC Router as its model provider and, outside the PAC App and Bots, the
 * computer's PAC tools, skills and memory. Its data stays in ~/.pacli, apart from Pi's ~/.pi, and
 * it updates with ACO.
 */
import { main } from "@earendil-works/pi-coding-agent";

import { acoExtension } from "./aco.ts";
import { agentDir, hostMode, readCliConfig, retireLegacyRouter, updateNotice } from "./host.ts";
import pacRouter from "./router.ts";

const args = process.argv.slice(2);
const notice = updateNotice(args);
if (notice) {
  await new Promise<void>((resolve, reject) => {
    process.stdout.write(`${notice}\n`, (error) => (error ? reject(error) : resolve()));
  });
  process.exit(0);
}

const dir = agentDir(process.env);
// Branded installs read PACLI_*; the Pi name keeps an unbranded checkout on the same folder.
process.env.PACLI_CODING_AGENT_DIR = dir;
process.env.PI_CODING_AGENT_DIR = dir;
process.env.PI_SKIP_VERSION_CHECK = "1";
retireLegacyRouter(dir);

const extensions =
  hostMode(args, process.env) === "hosted"
    ? [pacRouter]
    : [pacRouter, acoExtension({ config: readCliConfig(process.env) })];
await main(args, { extensionFactories: extensions });
