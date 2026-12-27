import type { FilesService } from "./files/service.ts";
import type { BotsService } from "./bots/module.ts";
import type { ComputerLinkService } from "./computer-link/service.ts";
import type { PacRuntimeContext } from "./module.ts";
import type { NodesService } from "./nodes/module.ts";
import type { ToolkitService } from "./toolkit/module.ts";

/** Runtime-owned names and narrow read contracts. No store, transport, CLI or write
 * authority is passed to consumers. Resolve per call so unavailable or stopped
 * modules disappear and a restart cannot leave an old service captured. */
type Ports = {
  "computer-link": Pick<ComputerLinkService, "remoteDevicesForCli">;
  files: Pick<FilesService, "verifyVersion">;
  bots: Pick<BotsService, "botIdForThread">;
  toolkit: Pick<
    ToolkitService,
    "canList" | "isEnabled" | "canCallWithoutApproval" | "approvalFor"
  > & {
    registry: Pick<ToolkitService["registry"], "calls" | "info">;
  };
  nodes: { node: Pick<NodesService["node"], "operationReceipt" | "resolveDevice"> };
};

export function readService<K extends keyof Ports>(
  ctx: PacRuntimeContext,
  name: K,
): Ports[K] | undefined {
  return ctx.getService<Ports[K]>(name);
}
