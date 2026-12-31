import { LLM_API } from "@t3tools/pac-contracts";
import type { Endpoint } from "../ingress/inferenceEndpoint.ts";
import { isRecord, PacHttpError } from "../util.ts";

export const maxBytes = 2 * 1024 * 1024;
export const invalid = () => new PacHttpError(400, "invalid_argument", "Invalid model request.");

export function createRouterInvoke(endpoint: () => Endpoint | undefined, request: typeof fetch) {
  // Never forward client headers, credentials, arbitrary paths or query parameters.
  // The control plane validates each model's request and owns routing and accounting.
  return async function invoke(
    path: (typeof LLM_API)[keyof typeof LLM_API],
    input?: unknown,
  ): Promise<unknown> {
    const target = endpoint();
    if (!target) throw new PacHttpError(403, "not_enrolled", "This computer is not enrolled.");
    if (path !== LLM_API.models && !isRecord(input)) throw invalid();
    const body = JSON.stringify(input);
    if (body && Buffer.byteLength(body) > maxBytes)
      throw new PacHttpError(413, "too_large", "Model request too large.");
    try {
      const response = await request(target.base + path.slice("/pac/llm/v1".length), {
        method: path === LLM_API.models ? "GET" : "POST",
        headers: { authorization: "Bearer " + target.token, "content-type": "application/json" },
        ...(body ? { body } : {}),
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(path === LLM_API.models ? 15000 : 180000),
      });
      if (!response.ok) {
        await response.body?.cancel();
        const status = response.status;
        if (status === 400) throw invalid();
        if (status === 402)
          throw new PacHttpError(status, "budget_exceeded", "Insufficient API credit.");
        if (status === 403 || status === 401)
          throw new PacHttpError(403, "access_denied", "Model access denied.");
        if (status === 429) throw new PacHttpError(status, "busy", "Too many requests.");
        throw new PacHttpError(503, "unavailable", "Model API unavailable.");
      }
      return await response.json();
    } catch (error) {
      if (error instanceof PacHttpError) throw error;
      // Never include transport details in a tool result or retry a billable request.
      throw new PacHttpError(503, "unavailable", "Model API unavailable.");
    }
  };
}
