import type { ProviderDriverKind, ProviderInstanceId, ServerProvider } from "@t3tools/contracts";

export const PACLI_INSTANCE_ID = "pacli";

const PACLI_BRAND_FAMILIES = new Set([
  "claude",
  "deepseek",
  "gemini",
  "glm",
  "gpt",
  "grok",
  "kimi",
  "minimax",
  "qwen",
]);

export function pacliModelBaseName(slug: string): string | undefined {
  const id = slug.replace(/^pac-router\//u, "").toLowerCase();
  const family = /^[a-z]+/u.exec(id)?.[0];
  if (!family || !PACLI_BRAND_FAMILIES.has(family)) return undefined;
  return id
    .replace(/-award$/u, "")
    .replace(/^(claude-[a-z]+-\d+)-(\d+)$/u, "$1.$2")
    .replace(/^qwen(?=\d)/u, "qwen ")
    .replaceAll("-", " ")
    .toUpperCase();
}

export function pacliModelDisplayName(slug: string): string | undefined {
  const baseName = pacliModelBaseName(slug);
  if (!baseName) return undefined;
  return slug.toLowerCase().endsWith("-award") ? baseName + " · Award" : baseName;
}

export interface PacliProviderIdentity {
  readonly instanceId?: ProviderInstanceId | string | undefined;
  readonly driverKind?: ProviderDriverKind | string | undefined;
  readonly driver?: ProviderDriverKind | string | undefined;
  readonly displayName?: string | undefined;
}

/**
 * Pacli is ACO's own CLI: built on Pi (so it uses the Pi driver) but shipped and updated with
 * ACO. It has its own name and icon and never offers a Pi update.
 */
export function isPacliProvider(input: PacliProviderIdentity): boolean {
  if (input.instanceId === PACLI_INSTANCE_ID) return true;
  const driverKind = input.driverKind ?? input.driver;
  return driverKind === "pi" && input.displayName?.trim().toLowerCase() === PACLI_INSTANCE_ID;
}

/** Older ACO servers emitted Pi's synthetic `slug: "default"` ("Pi default") on Pacli. */
export function withoutPacliDefaultModel<
  T extends { readonly slug: string; readonly isCustom?: boolean | undefined },
>(provider: PacliProviderIdentity, models: ReadonlyArray<T>): ReadonlyArray<T> {
  if (!isPacliProvider(provider)) return models;
  if (!models.some((model) => model.slug === "default" && !model.isCustom)) return models;
  return models.filter((model) => model.slug !== "default" || model.isCustom);
}

export function isPacliSyntheticDefaultModel(
  provider: PacliProviderIdentity,
  model: string | null | undefined,
  customSlugs?: ReadonlySet<string>,
): boolean {
  return model === "default" && isPacliProvider(provider) && !customSlugs?.has("default");
}

export function sanitizePacliProvider(provider: ServerProvider): ServerProvider {
  if (!isPacliProvider(provider)) return provider;
  const filtered = withoutPacliDefaultModel(provider, provider.models);
  let renamed = false;
  const models = filtered.map((model) => {
    if (model.isCustom) return model;
    const displayName = pacliModelDisplayName(model.slug);
    if (!displayName || displayName === model.name) return model;
    renamed = true;
    return { ...model, name: displayName };
  });
  if (filtered === provider.models && !renamed) return provider;
  return { ...provider, models };
}

const sanitizedProvidersCache = new WeakMap<
  ReadonlyArray<ServerProvider>,
  ReadonlyArray<ServerProvider>
>();

export function sanitizePacliProviders(
  providers: ReadonlyArray<ServerProvider>,
): ReadonlyArray<ServerProvider> {
  const cached = sanitizedProvidersCache.get(providers);
  if (cached) return cached;
  let changed = false;
  const next = providers.map((provider) => {
    const sanitized = sanitizePacliProvider(provider);
    if (sanitized !== provider) changed = true;
    return sanitized;
  });
  const result = changed ? next : providers;
  sanitizedProvidersCache.set(providers, result);
  return result;
}
