import type { PacAccountComputer } from "@t3tools/pac-bridge";

export type SubscriptionState = "review" | "active" | "ending" | "past-due" | "manual";

/** An unavailable paid-through date alone says nothing about who manages billing. */
export function subscriptionState(
  computer: Pick<
    PacAccountComputer,
    "status" | "cancelAtPeriodEnd" | "provider" | "renewsAt" | "billingState"
  >,
): SubscriptionState {
  if (computer.provider === "manual") return "manual";
  if (computer.billingState === "review") return "review";
  if (computer.billingState === "deletion" || computer.billingState === "off") return "ending";
  if (computer.status === "past_due" || computer.billingState === "action") return "past-due";
  return computer.cancelAtPeriodEnd ? "ending" : "active";
}

export type BillingPeriod =
  | { readonly kind: "month"; readonly count: number }
  | { readonly kind: "year"; readonly count: number }
  | null;

export const billingPeriod = (
  computer: Pick<PacAccountComputer, "interval" | "intervalCount">,
): BillingPeriod =>
  computer.interval === "month" || computer.interval === "year"
    ? { kind: computer.interval, count: Math.max(1, computer.intervalCount) }
    : null;

export function formatMoney(amount: number, currency: string, locale?: string): string {
  try {
    return new Intl.NumberFormat(locale, { style: "currency", currency }).format(amount / 100);
  } catch {
    return `${(amount / 100).toFixed(2)} ${currency.toUpperCase()}`;
  }
}

/** "4 核 · 8 GB 内存 · 160 GB 存储 · 法兰克福" without the parts the plan does not say. */
export function specParts(
  computer: Pick<PacAccountComputer, "spec" | "regionName"> | null,
  words: {
    readonly cores: (count: number) => string;
    readonly memory: (gb: number) => string;
    readonly storage: (gb: number) => string;
  },
): string[] {
  if (computer === null) return [];
  const parts: string[] = [];
  const spec = computer.spec;
  if (spec?.cpu) parts.push(words.cores(spec.cpu));
  if (spec?.ramGb) parts.push(words.memory(spec.ramGb));
  if (spec?.diskGb) parts.push(words.storage(spec.diskGb));
  if (computer.regionName) parts.push(computer.regionName);
  return parts;
}
