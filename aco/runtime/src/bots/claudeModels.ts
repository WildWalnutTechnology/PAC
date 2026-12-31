// oxlint-disable effecttsgo/node-builtin-import -- Standalone module staged into the OpenMausBot Node process.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

type Row = Record<string, unknown>;
interface Model {
  id: string;
  name: string;
  status: "current";
  contextWindow?: number;
  minCliVersion?: string;
}
interface Manifest {
  engines: { claude: { models: { id: string; aliases?: string[] }[] } };
}

function object(value: unknown): Row {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Row) : {};
}

// The same rules OpenMausBot applies to its own list. An ID reaches the CLI's command line.
const MODEL_ID = /^claude-[a-z0-9.-]{1,150}$/;
const CLI_VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;

function read(file: string, source?: string) {
  try {
    const raw = object(JSON.parse(NodeFS.readFileSync(file, "utf8")));
    // ACO's download cache wraps the manifest, the copy in its source does not.
    if (source && raw.source !== source) return { updatedAt: 0, models: [] };
    const manifest = object(source ? raw.manifest : raw);
    const catalog = object(object(manifest.providers).claudeAgent);
    const profiles = object(catalog.profiles);
    const models: Model[] = [];
    for (const item of Array.isArray(catalog.models) ? catalog.models : []) {
      const { slug, name, status, profile, adapter } = object(item);
      if (status !== "current" || typeof slug !== "string" || !MODEL_ID.test(slug)) continue;
      const shared = object(object(object(profiles[String(profile)]).adapter).claudeCode);
      const window = shared.fixedContextWindowTokens;
      const floor = object(object(adapter).claudeCode).minVersion;
      models.push({
        id: slug,
        name: typeof name === "string" && name ? name : slug,
        status,
        ...(Number.isSafeInteger(window) && (window as number) > 0
          ? { contextWindow: window as number }
          : {}),
        ...(typeof floor === "string" && CLI_VERSION.test(floor) ? { minCliVersion: floor } : {}),
      });
    }
    return { updatedAt: Date.parse(String(manifest.updatedAt)) || 0, models };
  } catch {
    return { updatedAt: 0, models: [] };
  }
}

/**
 * Adds the current Claude models of ACO's own manifest to the engine's list, so a Bot can run what
 * an ordinary conversation can. Upstream's entries, order and default stay.
 */
export function claudeModels(state: string | undefined, bundled: string, source?: string) {
  const cache = source && state && NodePath.join(state, "model-manifest.json");
  const shipped = read(bundled);
  let stamp: string | undefined;
  let models = shipped.models;
  let told = "";
  let merged: { from: Manifest; models: Model[]; to: Manifest } | undefined;

  const current = () => {
    const stat = cache ? NodeFS.statSync(cache, { throwIfNoEntry: false }) : undefined;
    const next = stat ? stat.mtimeMs + ":" + stat.size + ":" + stat.ino : "";
    if (next !== stamp) {
      stamp = next;
      const saved = cache && next ? read(cache, source) : shipped;
      // An ACO release can be newer than the last download, as in ACO's ModelManifest.
      models =
        saved.models.length && saved.updatedAt >= shipped.updatedAt ? saved.models : shipped.models;
    }
    return models;
  };

  return {
    merge<T extends Manifest>(manifest: T): T {
      const list = current();
      if (merged?.from === manifest && merged.models === list) return merged.to as T;
      const claude = manifest.engines.claude;
      const known = new Set(claude.models.flatMap((model) => [model.id, ...(model.aliases ?? [])]));
      const added = list.filter((model) => !known.has(model.id));
      const to = added.length
        ? {
            ...manifest,
            engines: {
              ...manifest.engines,
              claude: { ...claude, models: [...added, ...claude.models] },
            },
          }
        : manifest;
      merged = { from: manifest, models: list, to };
      return to;
    },
    /** True once per change, including the first look: the engine starts from a saved list. */
    changed() {
      const now = JSON.stringify(current());
      if (now === told) return false;
      told = now;
      return true;
    },
  };
}
