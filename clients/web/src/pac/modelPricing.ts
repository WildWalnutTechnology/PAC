import { useSyncExternalStore } from "react";
import { pacBridge } from "./account/pacAccountStore";
import { PAC_WEBSITE_URL } from "./website";

export interface Rates {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite?: number;
}

export interface PacLongContextPrice {
  readonly above: number;
  readonly usdPerMillion?: Rates;
  readonly official?: Rates;
}

export type PacTier = "standard" | "award";

interface PacModelMeta {
  readonly tier?: PacTier;
  readonly discountRatio?: number;
  readonly queueNotice?: "long_queue" | "budget_route";
  readonly contextTokens?: number;
  readonly long?: PacLongContextPrice;
}

export type PacModelPrice =
  | ({
      readonly usdPerMillion: Rates;
      readonly official: Rates;
      readonly dynamicPricing: true;
    } & PacModelMeta)
  | ({
      readonly usdPerMillion: Rates;
      readonly official?: Rates;
      readonly dynamicPricing?: never;
    } & PacModelMeta)
  | ({
      readonly usdPerMillion?: never;
      readonly official: Rates;
      readonly dynamicPricing?: never;
    } & PacModelMeta);

type Prices = ReadonlyMap<string, PacModelPrice>;
const empty: Prices = new Map();
const currencies = new Map<string, Intl.NumberFormat>();

const isAmount = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;

export function formatPacModelPrice(value: number | undefined, locale = "en") {
  if (!isAmount(value)) return "–";
  let formatter = currencies.get(locale);
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, {
      style: "currency",
      currency: "USD",
      currencyDisplay: "narrowSymbol",
      maximumFractionDigits: 9,
    });
    currencies.set(locale, formatter);
  }
  return formatter.format(value);
}

export function formatPacTokenWindow(tokens: number): string {
  if (tokens >= 1_000_000 && tokens % 1_000_000 === 0) return `${tokens / 1_000_000}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}K`;
  return String(tokens);
}

export function pacModelPriceFor(prices: Prices, slug: string): PacModelPrice | undefined {
  return prices.get(slug.replace(/^pac-router\//u, ""));
}

export function pacTierFor(slug: string): PacTier {
  return /^(?:pac-router\/)?(?:gpt|claude)-[a-z0-9.-]+-award$/u.test(slug) ? "award" : "standard";
}

export function isPacRouterSlug(slug: string): boolean {
  return /^(?:pac-router\/)?[a-z0-9.-]+$/u.test(slug);
}

export function pacPausedOptions(prices: Prices, models: ReadonlyArray<{ slug: string }>) {
  // A public price is never an entitlement. Add only disabled rows that Pi
  // omitted from its list of executable models, retaining the provider prefix.
  const present = new Set(models.map(({ slug }) => slug.replace(/^pac-router\//u, "")));
  return Array.from(prices).flatMap(([id, price]) =>
    price.tier && !price.usdPerMillion && !present.has(id)
      ? [{ slug: "pac-router/" + id, name: id, subProvider: "pac-router" }]
      : [],
  );
}

function tierMetadata(
  row: Record<string, unknown>,
  sale: Rates,
  official: Rates | undefined,
  long?: PacLongContextPrice,
): PacModelMeta {
  if (row.tier !== "standard" && row.tier !== "award") return {};
  const tier = row.tier;
  const queueNotice =
    tier === "award" && (row.queueNotice === "long_queue" || row.queueNotice === "budget_route")
      ? row.queueNotice
      : undefined;
  const ratio = official?.input ? Number((sale.input / official.input).toFixed(9)) : 0;
  const matches = (rates: Rates, listRates?: Rates) =>
    (Object.keys(rates) as (keyof Rates)[]).every((key) => {
      const list = listRates?.[key];
      const price = rates[key];
      return list !== undefined && price !== undefined && Math.abs(price - list * ratio) < 1e-9;
    });
  const verified =
    ratio > 0 &&
    ratio <= 1 &&
    matches(sale, official) &&
    (!long?.usdPerMillion || matches(long.usdPerMillion, long.official));
  return {
    tier,
    ...(verified ? { discountRatio: ratio } : {}),
    ...(queueNotice ? { queueNotice } : {}),
  };
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function rates(value: unknown): Rates | undefined {
  if (!isRecord(value)) return;
  const { input, output, cacheRead, cacheWrite } = value;
  if (!isAmount(input) || !isAmount(output) || !isAmount(cacheRead)) return;
  if (cacheWrite !== undefined && !isAmount(cacheWrite)) return;
  return cacheWrite !== undefined && cacheWrite > 0
    ? { input, output, cacheRead, cacheWrite }
    : { input, output, cacheRead };
}

function withinOfficial(sale: Rates, official: Rates): boolean {
  if (
    sale.input > official.input ||
    sale.output > official.output ||
    sale.cacheRead > official.cacheRead
  ) {
    return false;
  }
  if (sale.cacheWrite !== undefined) {
    return official.cacheWrite !== undefined && sale.cacheWrite <= official.cacheWrite;
  }
  return true;
}

function parseMeta(
  row: Record<string, unknown>,
  paused: boolean,
  dynamic: boolean,
): PacModelMeta | null {
  const rawCtx = row.contextTokens ?? (isRecord(row.agent) ? row.agent.contextTokens : undefined);
  const contextTokens =
    typeof rawCtx === "number" && Number.isSafeInteger(rawCtx) && rawCtx >= 1_000
      ? rawCtx
      : undefined;

  let long: PacLongContextPrice | undefined;
  if (isRecord(row.long)) {
    const above = row.long.above;
    if (typeof above === "number" && Number.isSafeInteger(above) && above > 0) {
      if (paused) {
        const list = rates(row.long.official) ?? rates(row.long.usdPerMillion);
        if (list) long = { above, official: list };
      } else {
        const sale = rates(row.long.usdPerMillion);
        const list = rates(row.long.official);
        if (sale) {
          if (dynamic && (!list || !withinOfficial(sale, list))) return null;
          long = list
            ? { above, usdPerMillion: sale, official: list }
            : { above, usdPerMillion: sale };
        }
      }
    }
  }

  return {
    ...(contextTokens !== undefined ? { contextTokens } : {}),
    ...(long !== undefined ? { long } : {}),
  };
}

export function readPacModelPrices(catalog: unknown): Prices {
  if (!isRecord(catalog) || !Array.isArray(catalog.data)) return empty;
  const prices = new Map<string, PacModelPrice>();
  for (const row of catalog.data) {
    if (!isRecord(row) || row.kind !== "chat") continue;
    if (typeof row.id !== "string" || !/^[a-z0-9.-]{1,100}$/u.test(row.id)) continue;
    const usdPerMillion = rates(row.usdPerMillion);
    if (!usdPerMillion) continue;
    const official = rates(row.official);
    if (row.tier !== undefined && row.tier !== pacTierFor(row.id)) continue;
    // Legacy paused rows only have the official rate in usdPerMillion.
    if (row.available === false) {
      const meta = parseMeta(row, true, false);
      const tier = tierMetadata(row, usdPerMillion, official);
      prices.set(row.id, { official: official ?? usdPerMillion, ...meta, ...tier });
      continue;
    }
    const dynamic = row.dynamicPricing === true;
    const meta = parseMeta(row, false, dynamic || row.tier !== undefined);
    if (!meta) continue;
    const tier = tierMetadata(row, usdPerMillion, official, meta.long);
    if (dynamic || tier.tier) {
      if (!official || !withinOfficial(usdPerMillion, official)) {
        continue;
      }
      prices.set(
        row.id,
        dynamic
          ? { usdPerMillion, official, dynamicPricing: true, ...meta, ...tier }
          : { usdPerMillion, official, ...meta, ...tier },
      );
      continue;
    }
    prices.set(
      row.id,
      official ? { usdPerMillion, official, ...meta } : { usdPerMillion, ...meta },
    );
  }
  return prices;
}

async function fetchCatalog(signal: AbortSignal): Promise<unknown> {
  const bridge = pacBridge();
  if (bridge) return bridge.routerModels?.();
  const response = await fetch(PAC_WEBSITE_URL + "/api/router/models", {
    credentials: "omit",
    referrerPolicy: "no-referrer",
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  });
  return response.ok ? response.json() : null;
}

// The list and the effort column share one public quote, only while the picker is visible.
let prices = empty;
const listeners = new Set<() => void>();
let request: AbortController | undefined;
let timer: ReturnType<typeof setInterval> | undefined;

function publish(next: Prices) {
  prices = next;
  for (const notify of listeners) notify();
}

function refresh() {
  request?.abort();
  request = new AbortController();
  const { signal } = request;
  void fetchCatalog(signal)
    .then((catalog) =>
      isRecord(catalog) && Array.isArray(catalog.data) ? readPacModelPrices(catalog) : null,
    )
    .catch(() => null)
    .then((next) => {
      if (signal.aborted) return;
      // A failed refresh cannot authorize a previously paused route. Hide
      // stale prices until the public service supplies a valid quote again.
      publish(next ?? new Map([...prices].filter(([, price]) => !price.usdPerMillion)));
    });
}

function refreshWhenVisible() {
  if (!document.hidden) refresh();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    document.addEventListener("visibilitychange", refreshWhenVisible);
    timer = setInterval(refreshWhenVisible, 60_000);
    refresh();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    document.removeEventListener("visibilitychange", refreshWhenVisible);
    clearInterval(timer);
    request?.abort();
    prices = empty;
  };
}

const inactive = () => () => {};
const snapshot = () => prices;
const noPrices = () => empty;

export function usePacModelPrices(enabled: boolean): Prices {
  return useSyncExternalStore(
    enabled ? subscribe : inactive,
    enabled ? snapshot : noPrices,
    noPrices,
  );
}
