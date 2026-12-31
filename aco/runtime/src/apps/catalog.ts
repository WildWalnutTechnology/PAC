// oxlint-disable effecttsgo/node-builtin-import -- Reads the app catalog folder from disk.
/**
 * 06 · 6.7 the local catalog in pac-apps/: <app>/pac-app.json (source "pac"), tools/<app>/ (tool-only),
 * catalog/<name>.json|yaml or catalog/<name>/pac-app.json (source "catalog"). A catalog file is a
 * manifest or { manifest, title?, description?, icon? }.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  APP_CATEGORIES,
  DEFAULT_APP_DISCOVER_IDS,
  appDisplayDescription,
  appDisplayTitle,
  isAppListed,
  isRetiredCatalogApp,
  type AppCategory,
  type AppManifest,
  type CatalogCollection,
  type CatalogFeature,
} from "@t3tools/pac-contracts";
import { parse as parseYaml } from "yaml";

import { locatePacAssetDir } from "../assets.ts";
import type { PacLogger } from "../module.ts";
import { isRecord } from "../util.ts";
import { parseManifestText, readManifestDir, validateManifest } from "./manifest.ts";

export interface CatalogEntry {
  manifest: AppManifest;
  title: string;
  description: string;
  icon?: string;
  source: "pac" | "catalog";
  /** Still part of the snapshot for validation and updates on computers that installed it. */
  unlisted?: boolean;
  /** Folder holding the manifest (compose file, Dockerfile). */
  dir: string;
  category?: AppCategory;
  tags?: string[];
  featured?: CatalogFeature;
  homepage?: string;
}

/** The development catalog: PAC_APPS_CATALOG_DIR or the checkout's aco/apps (see ../assets.ts). */
export function defaultCatalogDir(): string {
  return locatePacAssetDir("pac-apps") ?? NodePath.resolve("pac-apps");
}

const SKIP = new Set(["catalog", "tools", "node_modules"]);
export const DEFAULT_APP_CATALOG_URL = "https://www.pac.computer/app-center/catalog.json";

function describe(
  raw: Record<string, unknown>,
  manifest: AppManifest,
  source: "pac" | "catalog",
  dir: string,
): CatalogEntry {
  const title = typeof raw.title === "string" ? raw.title : (manifest.ui?.title ?? manifest.id);
  const description =
    typeof raw.description === "string"
      ? raw.description
      : typeof (manifest as unknown as Record<string, unknown>).description === "string"
        ? ((manifest as unknown as Record<string, unknown>).description as string)
        : "";
  const icon = typeof raw.icon === "string" ? raw.icon : manifest.ui?.icon;
  return {
    manifest,
    title: appDisplayTitle(manifest.id, title),
    description: appDisplayDescription(manifest.id, description),
    ...(icon ? { icon } : {}),
    source,
    dir,
    ...catalogMeta(raw, manifest as unknown as Record<string, unknown>),
  };
}

/**
 * 应用中心 metadata (category, tags, featured, homepage): in the wrapper of a catalog file, or
 * beside the manifest fields of a pac-app.json. Unknown categories and malformed values are dropped.
 */
export function catalogMeta(
  raw: Record<string, unknown>,
  manifest: Record<string, unknown>,
): Pick<CatalogEntry, "category" | "tags" | "featured" | "homepage"> {
  const pick = (key: string) => (raw[key] !== undefined ? raw[key] : manifest[key]);
  const category = pick("category");
  const tags = pick("tags");
  const featured = pick("featured");
  const homepage = pick("homepage");
  return {
    ...(typeof category === "string" && (APP_CATEGORIES as readonly string[]).includes(category)
      ? { category: category as AppCategory }
      : {}),
    ...(Array.isArray(tags) && tags.every((tag) => typeof tag === "string") && tags.length > 0
      ? { tags: tags as string[] }
      : {}),
    ...(isRecord(featured) &&
    typeof featured.headline === "string" &&
    typeof featured.body === "string"
      ? { featured: { headline: featured.headline, body: featured.body } }
      : {}),
    ...(typeof homepage === "string" && /^https:\/\//.test(homepage) ? { homepage } : {}),
  };
}

function readCatalogPresentation(root: string, log?: PacLogger): Record<string, unknown> {
  const file = NodePath.join(root, "catalog", "collections.json");
  try {
    const raw: unknown = JSON.parse(NodeFS.readFileSync(file, "utf8"));
    return isRecord(raw) ? raw : {};
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      log?.warn("PAC catalog collections are invalid", { file });
    return {};
  }
}

export function loadCatalogPresentation(root = defaultCatalogDir(), log?: PacLogger, url?: string) {
  const { collections, discover } = readCatalogPresentation(root, log);
  // Official snapshots can predate discover, including the last good snapshot kept offline.
  if (!Array.isArray(discover) && url === DEFAULT_APP_CATALOG_URL) {
    return { discover: DEFAULT_APP_DISCOVER_IDS, collections: [] };
  }
  return {
    discover: Array.isArray(discover)
      ? discover.filter((id): id is string => typeof id === "string" && !isRetiredCatalogApp(id))
      : null,
    collections: parseCollections(collections),
  };
}

export function loadCollections(root = defaultCatalogDir(), log?: PacLogger): CatalogCollection[] {
  return loadCatalogPresentation(root, log).collections;
}

function parseCollections(collections: unknown): CatalogCollection[] {
  const list = Array.isArray(collections) ? collections : [];
  return list.flatMap((entry) =>
    isRecord(entry) &&
    typeof entry.id === "string" &&
    typeof entry.title === "string" &&
    typeof entry.description === "string" &&
    typeof entry.tag === "string"
      ? [{ id: entry.id, title: entry.title, description: entry.description, tag: entry.tag }]
      : [],
  );
}

function fromDir(
  dir: string,
  source: "pac" | "catalog",
  log?: PacLogger,
): CatalogEntry | undefined {
  const result = readManifestDir(dir);
  if (!result) return undefined;
  if (!result.ok) {
    log?.warn("PAC app manifest is invalid", { file: result.file, errors: result.errors });
    return undefined;
  }
  return describe({}, result.manifest, source, dir);
}

function subdirs(dir: string): string[] {
  try {
    return NodeFS.readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => NodePath.join(dir, entry.name));
  } catch {
    return [];
  }
}

export function loadCatalog(
  root = defaultCatalogDir(),
  log?: PacLogger,
  discover = loadCatalogPresentation(root, log).discover,
): CatalogEntry[] {
  const entries: CatalogEntry[] = [];
  const seen = new Set<string>();
  const add = (entry: CatalogEntry | undefined) => {
    if (!entry || seen.has(entry.manifest.id)) return;
    seen.add(entry.manifest.id);
    if (!isAppListed(entry.manifest.id, entry.source, discover)) {
      entry.unlisted = true;
    }
    entries.push(entry);
  };

  for (const dir of subdirs(root)) {
    if (SKIP.has(NodePath.basename(dir))) continue;
    add(fromDir(dir, "pac", log));
  }
  // The SSH profile offers only the applications with a local build recipe.
  if (process.env.PAC_COMMUNITY === "1")
    return entries.filter(({ manifest, dir }) =>
      manifest.runtime?.image?.startsWith("localhost/pac-community/") &&
      NodeFS.existsSync(NodePath.join(dir, "Dockerfile")),
    );
  for (const dir of subdirs(NodePath.join(root, "tools"))) add(fromDir(dir, "pac", log));

  const catalogDir = NodePath.join(root, "catalog");
  let files: string[] = [];
  try {
    files = NodeFS.readdirSync(catalogDir).filter(
      (name) =>
        /\.(json|ya?ml)$/i.test(name) &&
        !name.endsWith(".schema.json") &&
        name !== "collections.json",
    );
  } catch {
    files = [];
  }
  for (const name of files.sort()) {
    const file = NodePath.join(catalogDir, name);
    let text: string;
    try {
      text = NodeFS.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const parsed = parseManifestText(text, name);
    if (parsed.ok) {
      add(
        describe(
          parsed.manifest as unknown as Record<string, unknown>,
          parsed.manifest,
          "catalog",
          catalogDir,
        ),
      );
      continue;
    }
    // Wrapped form: { manifest, title, description, icon }.
    let raw: unknown;
    try {
      raw = /\.json$/i.test(name) ? JSON.parse(text) : parseYaml(text);
    } catch {
      raw = undefined;
    }
    if (isRecord(raw) && isRecord(raw.manifest)) {
      const inner = validateManifest(raw.manifest);
      if (inner.ok) {
        add(describe(raw, inner.manifest, "catalog", catalogDir));
        continue;
      }
      log?.warn("PAC catalog entry is invalid", { file, errors: inner.errors });
      continue;
    }
    log?.warn("PAC catalog entry is invalid", { file, errors: parsed.errors });
  }
  for (const dir of subdirs(catalogDir)) add(fromDir(dir, "catalog", log));
  return entries;
}
