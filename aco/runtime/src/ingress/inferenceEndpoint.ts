/* oxlint-disable effecttsgo/node-builtin-import -- Derive separate inference credentials from the host enrollment. */
import * as NodeCrypto from "node:crypto";
import { readIngressConfig } from "./module.ts";

export interface Endpoint {
  base: string;
  token: string;
}
export function inferenceEndpoint(
  scope: "memory" | "llm",
  env: NodeJS.ProcessEnv = process.env,
): Endpoint | undefined {
  // The same enrollment is used even when incoming public hooks are disabled.
  const config = readIngressConfig({ ...env, PAC_INGRESS: "1" });
  if (!config || !/^[A-Za-z0-9_-]{1,128}$/.test(config.serverId)) return;
  let url: URL;
  try {
    url = new URL(config.controlPlaneUrl);
  } catch {
    return;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return;
  const base = url.origin + "/api/runtime/" + scope + "/" + config.serverId + "/v1";
  // Never give an inference process the enrollment token or a provider key.
  const token = NodeCrypto.createHmac("sha256", config.token)
    .update("pac-" + scope + "-v1:" + config.serverId)
    .digest("hex");
  return { base, token };
}
