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

// The self-hosted build uses the provider selected by the operator. It has no PAC quotes.
export function usePacModelPrices(_enabled: boolean): Prices {
  return empty;
}
