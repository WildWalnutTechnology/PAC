import { createHarness, harnesses } from "../design-agents/harness.mjs";
import { modelArgs } from "../design-agents/models.mjs";
import { statusArgs, textArgs, validModelId } from "../design-agents/providers.mjs";

const agents = harnesses.map(([id, bin, label]) => ({
  id: id === "antigravity" ? "agy" : id,
  bin,
  label: id === "pacli" ? "PACLI" : label,
}));

export function createAgentBridge() {
  const pending = new Map();
  let closed = false;
  const harness = createHarness(({ id, out, models, exit }) => {
    const job = pending.get(id);
    if (!job) return;
    if (out) job.output += out;
    if (exit !== undefined) {
      pending.delete(id);
      job.done({
        ok: exit === 0,
        exit,
        cancelled: job.cancelled || closed,
        output: job.output.trim(),
        models,
      });
    }
  });

  function run(id, agent, op, args, prompt, model) {
    return new Promise((done, reject) => {
      if (pending.has(id) || closed) return reject(Error("Invalid CLI request"));
      pending.set(id, { output: "", done });
      try {
        harness.run(id, { agent, op, prompt, model, details: op === "models" }, args);
      } catch (error) {
        pending.delete(id);
        reject(error);
      }
    });
  }

  let scan;
  async function inspect({ id, label, bin }) {
    const version = await run(Symbol(), bin, "version", ["--version"]);
    if (!version.ok) return;
    const login = await run(Symbol(), bin, "status", statusArgs(bin));
    const auth = login.ok ? "ready" : login.exit === 1 ? "missing" : "unknown";
    // Share PAC App's per-instance catalogue, including its default and display
    // names. Older OpenTV clients still consume the flat list of native IDs.
    const { models: modelItems = [] } = await run(Symbol(), bin, "models", modelArgs(bin));
    return {
      id,
      label,
      bin,
      version: version.output,
      auth,
      models: modelItems.map(({ id }) => id),
      modelItems,
    };
  }
  async function discover() {
    // Keep heavy version probes bounded and leave room for in-flight turns.
    const results = [];
    for (let i = 0; i < agents.length; i += 4)
      results.push(...(await Promise.all(agents.slice(i, i + 4).map(inspect))));
    return results.filter(Boolean);
  }

  async function invoke({ id, path, method, body }) {
    if (path === "/v1/harness" && method === "GET") {
      scan ??= discover().finally(() => {
        scan = undefined;
      });
      return { status: 200, body: JSON.stringify({ agents: await scan }) };
    }
    const agent = agents.find((row) => row.id === body?.agent);
    if (
      path !== "/v1/harness/generate" ||
      method !== "POST" ||
      !agent ||
      (body.model !== undefined && !validModelId(body.model, agent.bin)) ||
      typeof body.prompt !== "string" ||
      !body.prompt.trim() ||
      body.prompt.length > 1500000 ||
      Object.keys(body).some((key) => !["agent", "prompt", "model"].includes(key))
    ) {
      throw Error("Invalid harness request");
    }
    const args = textArgs(agent.bin, body.model);
    const login = await run(id, agent.bin, "status", statusArgs(agent.bin));
    if (login.cancelled || closed || login.exit === 127)
      return { status: 502, body: '{"error":{"type":"cli_unavailable"}}' };
    if (login.exit === 1) return { status: 401, body: '{"error":{"type":"cli_login_required"}}' };
    const { ok, output } = await run(id, agent.bin, "generate", args, body.prompt, body.model);
    if (!ok || !output) return { status: 502, body: '{"error":{"type":"cli_unavailable"}}' };
    return { status: 200, body: JSON.stringify({ content: output }) };
  }
  return {
    invoke,
    cancel(id) {
      const job = pending.get(id);
      if (job) job.cancelled = true;
      harness.cancel(id);
    },
    close() {
      closed = true;
      harness.close();
    },
  };
}
