// The ACO provider registry persists the same machine catalogue it sends to
// PAC App. Only the default instance of each reviewed binary is executable.
// In particular, Pacli is a separate Pi instance and Devin is an ACP instance.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { providerInstance } from "./installation.mjs";
import { plainArgs, validModelId } from "./providers.mjs";

const home = NodeFS.realpathSync(NodeOS.homedir());
const cache = NodePath.join(home, ".t3/caches");

function readSnapshot(file) {
  const stat = NodeFS.lstatSync(file);
  if (!stat.isFile() || stat.size > 8 * 1024 * 1024 || NodeFS.realpathSync(file) !== file) return;
  return JSON.parse(NodeFS.readFileSync(file, "utf8"));
}

function options(rows, agent) {
  const result = new Map();
  for (const row of rows) {
    const id = row?.slug;
    if (!validModelId(id, agent) || result.has(id)) continue;
    const name = typeof row.name === "string" ? row.name.trim() : "";
    const label = name && name.length <= 200 && !/[\x00-\x1f\x7f]/.test(name) ? name : id;
    result.set(id, { id, label, ...(row.isDefault === true && { default: true }) });
    if (result.size >= 2048) break;
  }
  return [...result.values()];
}

// PACLI's Pi instance can advertise a synthetic "Pi default" without
// marking the actual default. Only select a model the CLI really listed.
function pacliOptions(rows) {
  const models = options(rows.filter((row) => row?.slug !== "default" || row.isCustom));
  try {
    const settings = readSnapshot(NodePath.join(home, ".pacli/settings.json"));
    const { defaultProvider, defaultModel } = settings ?? {};
    if (typeof defaultProvider !== "string" || typeof defaultModel !== "string") return models;
    const selected = models.find((m) => m.id === defaultProvider + "/" + defaultModel);
    if (selected) {
      for (const model of models) delete model.default;
      selected.default = true;
    }
  } catch {
    // The settings file is optional on a new computer.
  }
  return models;
}

function machineRows(agent) {
  const { instanceId, driver } = providerInstance(agent);
  if (!instanceId) return [];
  try {
    const provider = readSnapshot(NodePath.join(cache, instanceId + ".json"));
    if (
      provider?.instanceId === instanceId &&
      provider.driver === driver &&
      provider.enabled === true &&
      provider.installed === true &&
      Array.isArray(provider.models)
    )
      return provider.models;
  } catch {
    // A first boot, an unconfigured instance or an incomplete refresh can
    // leave no usable snapshot. Probe the installed CLI in that case.
  }
  return [];
}

export function machineModels(agent) {
  const rows = machineRows(agent);
  return agent === "pacli" ? pacliOptions(rows) : options(rows, agent);
}

// The SDKs group variants into one model. Pick the corresponding native
// id from this version of the CLI. Never pick a different model family or
// opt into a paid fast variant just because it happens to sort first.
export function cliModel(agent, model, native = []) {
  if ((agent !== "agy" && agent !== "cursor-agent") || !model) return model;
  const row = machineRows(agent).find((item) => item?.slug === model);
  if (!row || row.isCustom) return model;
  if (model === "default") return agent === "cursor-agent" && row.name === "Auto" ? "auto" : model;
  if (native.some(({ id }) => id === model)) return model;
  const choices = row.capabilities?.optionDescriptors;
  const option = (key) =>
    Array.isArray(choices) ? choices.find((o) => o?.id === key)?.currentValue : undefined;
  const level =
    option("thought_level") ??
    option("reasoning_effort") ??
    option("reasoning") ??
    option("effort");
  const bases = [model];
  if (agent === "cursor-agent") {
    // The CLI predates the SDK's names for older Claude and Grok families.
    bases.push("cursor-" + model);
    const legacy = /^claude-(opus|sonnet|haiku)-(\d+)(?:-(\d+))?$/.exec(model);
    if (legacy)
      bases.push("claude-" + legacy[2] + (legacy[3] ? "." + legacy[3] : "") + "-" + legacy[1]);
  }
  const variants = [];
  for (const { id } of native) {
    const base = bases.find((value) => id === value || id.startsWith(value + "-"));
    if (!base) continue;
    const suffix = id.slice(base.length);
    const match =
      /^(?:-thinking)?(?:-(none|minimal|low|medium|high|xhigh|max))?(?:-thinking)?$/.exec(suffix);
    if (match) variants.push({ id, level: match[1], thinking: suffix.includes("-thinking") });
  }
  const desired = variants.filter((v) => v.level === level);
  return (
    desired.find((v) => v.thinking === (option("thinking") === true))?.id ??
    desired[0]?.id ??
    variants[0]?.id ??
    model
  );
}

// No arguments, paths or custom commands are taken from the app.
export function modelArgs(agent) {
  if (agent === "pi" || agent === "pacli") return [...plainArgs(agent).slice(1), "--list-models"];
  return (
    new Map([
      ["codex", ["debug", "models"]],
      ["cursor-agent", ["--list-models"]],
      ["opencode", ["models"]],
      ["grok", ["models"]],
      ["agy", ["models"]],
      ["fx", ["models", "--json"]],
      ["devin", ["models", "list", "--format", "json"]],
      ["gemini", ["--list-models"]],
      ["muse", ["exec", "--list-models"]],
      ["kiro-cli", ["chat", "--no-interactive", "--list-models", "--format", "json"]],
    ]).get(agent) ?? []
  );
}

// Return model data only. Probe output can include account information or
// diagnostics and must not cross the container boundary.
export function parseModels(agent, stdout) {
  try {
    if (agent === "fx") {
      const { ids, models } = JSON.parse(stdout);
      const names = new Map(models?.map((row) => [row.id, row.name]));
      return options(ids.map((slug) => ({ slug, name: names.get(slug) })));
    }
    if (agent === "codex") {
      const data = JSON.parse(stdout);
      return options(
        (data.models ?? data)
          .filter((row) => !row.visibility || row.visibility === "list")
          .map((row) => ({ slug: row.slug, name: row.display_name })),
      );
    }
    if (agent === "devin") {
      const { families } = JSON.parse(stdout);
      return options(
        families.flatMap(({ variants }) =>
          variants.map((row) => ({ slug: row.model_uid, name: row.label })),
        ),
      );
    }
    if (agent === "kiro-cli") {
      const { models, default_model } = JSON.parse(stdout);
      return options(
        models.map((row) => ({
          slug: row.model_id,
          name: row.model_name,
          isDefault: row.model_id === default_model,
        })),
      );
    }
    const rows = [];
    for (const line of stdout.split(/\r?\n/)) {
      if (agent === "pi" || agent === "pacli") {
        const match = line.match(/^\s*(\S+)\s+(\S+)\s+\d/);
        if (match)
          rows.push({
            slug: match[1] + "/" + match[2],
            name: agent === "pacli" && match[1] === "pac-router" ? match[2] : undefined,
          });
      } else if (agent === "grok") {
        const match = line.match(/^\s*([*-])\s+(\S+)(?:\s+\(default\))?\s*$/);
        if (match) rows.push({ slug: match[2], isDefault: match[1] === "*" });
      } else {
        const pattern = {
          gemini: /^(\S+) \((.+)\)\s*$/,
          agy: /^(\S+)\t(.+)$/,
          "cursor-agent": /^\s*(\S+)\s+-\s+(.+)$/,
          opencode: /^(\S+\/\S+)$/,
          muse: /^([\w.-]+)(?:\t(.+))?$/,
        }[agent];
        const match = pattern && line.match(pattern);
        if (match) rows.push({ slug: match[1], name: match[2] });
      }
    }
    return agent === "pacli" ? pacliOptions(rows) : options(rows);
  } catch {
    return [];
  }
}
