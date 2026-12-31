/**
 * 应用中心 without React (06 · 6.7): sections, the featured banner, categories and collections,
 * all from the catalog's own metadata. Nothing is ranked: the catalog has no popularity data.
 */
import {
  APP_CATEGORIES,
  DEFAULT_APP_DISCOVER_IDS,
  appDisplayDescription,
  appDisplayTitle,
  isAppListed,
  isRetiredCatalogApp,
  type AppCategory,
  type CatalogApp,
  type CatalogCollection,
  type CatalogResponse,
  type InstalledApp,
} from "@t3tools/pac-contracts";

/** A missing Docker daemon is actionable on the selected computer. Keep registry and image failures distinct. */
export function dockerUnavailable(message: string | null | undefined): boolean {
  return (
    !!message &&
    /(?:failed to connect to (?:the )?docker (?:daemon|api)|cannot connect to (?:the )?docker daemon|spawn docker ENOENT|dial unix [^\n]*docker\.sock: connect: (?:no such file or directory|connection refused))/iu.test(
      message,
    )
  );
}

export function missingDockerBuilder(message: string | null | undefined): boolean {
  return (
    !!message &&
    /(?:unknown flag: --build-context\b|buildx component is missing or broken|docker: 'buildx' is not a docker command)/iu.test(
      message,
    )
  );
}

function catalogDisplayEntry(entry: CatalogApp): CatalogApp {
  const title = appDisplayTitle(entry.id, entry.title);
  const description = appDisplayDescription(entry.id, entry.description);
  return title === entry.title && description === entry.description
    ? entry
    : { ...entry, title, description };
}

/** Cached responses and older ACOs can still return the entire pre-curation catalog. */
export function appDiscovery(catalog: CatalogResponse | undefined) {
  const { discover = DEFAULT_APP_DISCOVER_IDS } = catalog ?? {};
  const hidden = new Set(catalog?.apps.filter((app) => app.unlisted).map((app) => app.id));
  const isListed = (app: Pick<InstalledApp, "id" | "source">) =>
    !hidden.has(app.id) && isAppListed(app.id, app.source, discover);
  return {
    isListed,
    collections: catalog?.discover === undefined ? [] : (catalog.collections ?? []),
  };
}

/** Older ACOs can offer withdrawn releases even after Discover no longer shows them. */
export function availableCatalogApps(catalog: CatalogResponse): CatalogApp[] {
  return catalog.discover === null
    ? catalog.apps
    : catalog.apps.filter((entry) => !isRetiredCatalogApp(entry.id));
}

/** Include installed entries missing from the snapshot for desktop deep links. Discover filters
 * this list separately, so an older app can still open its details without being promoted. */
export function catalogWithInstalledApps(
  catalog: CatalogResponse | undefined,
  installed: Iterable<InstalledApp>,
): CatalogApp[] {
  if (!catalog) return [];
  const entries = availableCatalogApps(catalog).map(catalogDisplayEntry);
  if (catalog.discover === null) return entries;
  for (const app of installed) {
    if (
      app.state === "not-installed" ||
      app.source === "custom" ||
      !app.manifest?.ui ||
      entries.some((entry) => entry.id === app.id)
    ) {
      continue;
    }
    const { manifest } = app;
    const category = APP_CATEGORIES.find(
      (name) => "category" in manifest && name === manifest.category,
    );
    entries.push({
      id: app.id,
      source: app.source,
      title: appDisplayTitle(app.id, app.title),
      description: appDisplayDescription(app.id, manifest.description || app.version),
      version: app.version,
      installedVersion: app.version,
      installed: true,
      ...(category ? { category } : {}),
      ...(app.icon ? { icon: app.icon } : {}),
      ...(manifest.kind && manifest.kind !== "web" ? { kind: manifest.kind } : {}),
      ...(manifest.needs?.memory_mb ? { memoryMb: manifest.needs.memory_mb } : {}),
      ...(manifest.opens ? { opens: manifest.opens } : {}),
      ...(manifest.data?.mounts?.length
        ? { mounts: manifest.data.mounts.map((mount) => mount.split(":", 1)[0]!) }
        : {}),
    });
  }
  return entries;
}

export type AppCenterSection =
  | "discover"
  | "collections"
  | "installed"
  | "updates"
  | "create"
  | "capabilities"
  | "agent-computer"
  | `category:${AppCategory}`
  | `collection:${string}`;

export type ParsedSection =
  | {
      readonly kind:
        | "discover"
        | "collections"
        | "installed"
        | "updates"
        | "create"
        | "capabilities"
        | "agent-computer";
    }
  | { readonly kind: "category"; readonly category: AppCategory }
  | { readonly kind: "collection"; readonly id: string };

export function parseSection(section: AppCenterSection): ParsedSection {
  if (section.startsWith("category:")) {
    const category = section.slice("category:".length);
    return (APP_CATEGORIES as readonly string[]).includes(category)
      ? { kind: "category", category: category as AppCategory }
      : { kind: "discover" };
  }
  if (section.startsWith("collection:")) {
    return { kind: "collection", id: section.slice("collection:".length) };
  }
  return {
    kind: section as
      | "discover"
      | "collections"
      | "installed"
      | "updates"
      | "create"
      | "capabilities"
      | "agent-computer",
  };
}

/** The banner: the first featured app not installed yet, else the first featured one. */
export function featuredApp(entries: ReadonlyArray<CatalogApp>): CatalogApp | null {
  const featured = entries.filter((entry) => entry.featured !== undefined);
  return featured.find((entry) => !entry.installed) ?? featured[0] ?? null;
}

/** Categories that have apps, in the catalog's order, with how many. */
export function categoryCounts(
  entries: ReadonlyArray<CatalogApp>,
): ReadonlyArray<{ readonly category: AppCategory; readonly count: number }> {
  return APP_CATEGORIES.map((category) => ({
    category,
    count: entries.filter((entry) => entry.category === category).length,
  })).filter((row) => row.count > 0);
}

export function collectionApps(
  entries: ReadonlyArray<CatalogApp>,
  collection: CatalogCollection,
): CatalogApp[] {
  return entries.filter((entry) => entry.tags?.includes(collection.tag) === true);
}

/** Collections that hold at least one app. */
export function liveCollections(
  entries: ReadonlyArray<CatalogApp>,
  collections: ReadonlyArray<CatalogCollection>,
): ReadonlyArray<{ readonly collection: CatalogCollection; readonly apps: CatalogApp[] }> {
  return collections
    .map((collection) => ({ collection, apps: collectionApps(entries, collection) }))
    .filter((row) => row.apps.length > 0);
}

/** Apps of a section that lists catalog entries. */
export function sectionEntries(
  section: ParsedSection,
  entries: ReadonlyArray<CatalogApp>,
  collections: ReadonlyArray<CatalogCollection>,
): CatalogApp[] {
  switch (section.kind) {
    case "category":
      return entries.filter((entry) => entry.category === section.category);
    case "collection": {
      const collection = collections.find((candidate) => candidate.id === section.id);
      return collection ? collectionApps(entries, collection) : [];
    }
    default:
      return [...entries];
  }
}

/** Catalog entries omit "web". Third-party web windows need the native origin isolation. */
export function requiresPacApp(entry: CatalogApp) {
  return entry.source === "catalog" && !entry.kind && !entry.toolOnly;
}

export interface MemoryWarning {
  readonly needMb: number;
  readonly totalMb: number;
}

/**
 * A heavy app on a small computer: the app asks for more than half of the computer's memory.
 * Null when the app or the computer does not say.
 */
export function memoryWarning(
  entry: Pick<CatalogApp, "memoryMb">,
  totalBytes: number | null,
): MemoryWarning | null {
  if (!entry.memoryMb || totalBytes === null || totalBytes <= 0) return null;
  const totalMb = Math.round(totalBytes / 1024 / 1024);
  return entry.memoryMb > totalMb / 2 ? { needMb: entry.memoryMb, totalMb } : null;
}

/** "4 GB" / "512 MB". */
export function memoryLabel(mb: number, locale: string | undefined): string {
  const format = new Intl.NumberFormat(locale, { maximumFractionDigits: 1, useGrouping: false });
  return mb >= 1024 ? format.format(mb / 1024) + " GB" : format.format(mb) + " MB";
}
