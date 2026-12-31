import type { ReactNode } from "react";
import { T, useGT, useLocale } from "gt-react";
import { ExternalLinkIcon, InfoIcon } from "lucide-react";

import { ensureLocalApi } from "~/localApi";
import {
  formatPacModelPrice,
  formatPacTokenWindow,
  type PacModelPrice,
  type PacTier,
  type Rates,
} from "./modelPricing";

import { PAC_WEBSITE_URL } from "./website";

const currency = "USD";
const routerBrand = "PAC Router";
const awardBrand = "Award";

function useDiscountText(ratio?: number) {
  const gt = useGT();
  const locale = useLocale();
  if (!ratio || ratio >= 1) return;
  const savings = new Intl.NumberFormat(locale, {
    style: "percent",
    maximumFractionDigits: 1,
  }).format(1 - ratio);
  // Chinese discounts express the fraction paid in tenths. Other locales
  // express the share saved. Both are derived from the same published rates.
  const chinese = locale.startsWith("zh");
  const amount = chinese
    ? new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(ratio * 10)
    : savings;
  return {
    badge: gt`${{ amount }} off`,
    best: gt`Up to ${{ amount }} off`,
    details: chinese
      ? gt`At ${{ amount }} of list price (save ${{ savings }})`
      : gt`${{ savings }} off the official price`,
  };
}

export function PacAwardBadge() {
  return <span data-pac-award-badge>{awardBrand}</span>;
}

export function PacPriceHeading({
  tier,
  onTierChange,
  bestAward,
  hasAward,
}: {
  tier: PacTier;
  onTierChange: (tier: PacTier) => void;
  bestAward: number | undefined;
  hasAward: boolean;
}) {
  const gt = useGT();
  const discount = useDiscountText(bestAward);
  const compact =
    false;
  // Keep the compact track and its larger tap targets together in the sheet.
  return (
    <div data-pac-price-heading data-phone-inline-controls={(undefined)}>
      <div data-pac-tier-bar>
        <span data-pac-price-brand>{routerBrand.toUpperCase()}</span>
        {hasAward && (
          <div role="group" aria-label={gt`Pricing tier`} data-pac-tiers>
            <button
              type="button"
              aria-pressed={tier === "standard"}
              onClick={() => onTierChange("standard")}
            >
              {gt`Standard`}
            </button>
            <button
              type="button"
              aria-pressed={tier === "award"}
              onClick={() => onTierChange("award")}
            >
              {gt`Economy Award`}
              {(discount) && <span data-pac-tier-best> · {discount.best}</span>}
            </button>
          </div>
        )}
      </div>
      {tier === "award" && (
        <p data-pac-queue-note>
          {(<InfoIcon aria-hidden className="size-3.5 shrink-0" />)}
          {(gt`Award rates are subsidized. Requests may queue longer at peak times.`)}
        </p>
      )}
      <div data-pac-price-columns>
        <span className="min-w-0 truncate" aria-label={gt`Per 1M tokens`}>
          {(currency + " / 1M")}
        </span>
        <span data-pac-price-cells>
          <span>{gt`Input`}</span>
          <span>{gt`Output`}</span>
          <span>{gt`Discount`}</span>
        </span>
      </div>
    </div>
  );
}

export function PacPriceCells({ price }: { price: PacModelPrice | undefined }) {
  const gt = useGT();
  const locale = useLocale();
  const discount = useDiscountText(price?.discountRatio);
  const paused = price && !price.usdPerMillion;
  return (
    <>
      {price?.queueNotice === "long_queue" && !paused && (
        <span data-pac-queue-badge>{gt`Longer queue`}</span>
      )}
      <span data-pac-price-cells>
        <span>
          <span className="sr-only">{gt`Input`} </span>
          {formatPacModelPrice(price?.usdPerMillion?.input, locale)}
        </span>
        <span>
          <span className="sr-only">{gt`Output`} </span>
          {formatPacModelPrice(price?.usdPerMillion?.output, locale)}
        </span>
        <span>
          {paused ? (
            gt`Paused`
          ) : discount ? (
            <span data-pac-discount aria-description={discount.details}>
              {discount.badge}
            </span>
          ) : (
            "–"
          )}
        </span>
      </span>
    </>
  );
}

function RateRows({
  sale,
  official,
  phone,
}: {
  sale: Rates | undefined;
  official: Rates | undefined;
  phone: boolean;
}) {
  const gt = useGT();
  const locale = useLocale();
  const hasCacheWrite = (sale?.cacheWrite ?? official?.cacheWrite) !== undefined;
  const rows: ReadonlyArray<readonly [keyof Rates, string]> = hasCacheWrite
    ? [
        ["input", gt`Input`],
        ["cacheRead", gt`Cache read`],
        ["cacheWrite", gt`Cache write`],
        ["output", gt`Output`],
      ]
    : [
        ["input", gt`Input`],
        ["cacheRead", gt`Cache read`],
        ["output", gt`Output`],
      ];
  if (phone) {
    return (
      <table>
        <thead>
          <tr>
            <th scope="col">{gt`Usage`}</th>
            <th scope="col">{gt`PAC price`}</th>
            <th scope="col">{gt`Official price`}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([key, label]) => (
            <tr key={key}>
              <th scope="row">{label}</th>
              <td>{formatPacModelPrice(sale?.[key], locale)}</td>
              <td>{formatPacModelPrice(official?.[key], locale)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }
  return (
    <dl className="my-2 flex flex-col gap-1.5 max-sm:my-1 max-sm:gap-1">
      {rows.map(([key, label]) => (
        <div key={key} className="flex flex-wrap items-baseline justify-between gap-x-1">
          <dt>{label}</dt>
          <dd className="ms-auto flex flex-wrap items-baseline justify-end gap-x-1 tabular-nums">
            <span className="font-medium text-foreground">
              {formatPacModelPrice(sale?.[key], locale)}
            </span>
            {official?.[key] !== undefined && (
              <span className="whitespace-nowrap text-2xs text-muted-foreground">
                {gt`(Official price ${{ amount: formatPacModelPrice(official[key], locale) }})`}
              </span>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function PacPriceDetails({
  price,
  preview,
  phoneIcon,
}: {
  phoneIcon?: ReactNode;
  price: PacModelPrice | undefined;
  preview?: string | undefined;
}) {
  const gt = useGT();
  const discount = useDiscountText(price?.discountRatio);
  const phone = phoneIcon !== undefined;
  return (
    <section data-pac-price-details>
      {phone ? (
        <>
          <div data-phone-price-summary="">
            {phoneIcon}
            <strong dir="auto">{preview}</strong>
            {price && !price.usdPerMillion ? (
              <span>{gt`Paused`}</span>
            ) : (
              price?.usdPerMillion && discount && <span data-pac-discount>{discount.details}</span>
            )}
          </div>
          <div data-phone-price-unit="">
            <span>{gt`USD / million tokens`}</span>
            {price?.contextTokens !== undefined && (
              <span>
                {gt`Context`} {formatPacTokenWindow(price.contextTokens)}
              </span>
            )}
          </div>
        </>
      ) : (
        <>
          {preview && (
            <p className="mb-1 truncate text-2xs font-medium text-foreground">{preview}</p>
          )}
          <div className="flex flex-wrap items-baseline justify-between gap-x-1">
            <h3 className="text-pac-sm font-medium text-foreground">
              {gt`PAC price`}
              {price && !price.usdPerMillion && <span> · {gt`Paused`}</span>}
            </h3>
            {price?.usdPerMillion && discount && <span data-pac-discount>{discount.details}</span>}
          </div>
          <div className="text-2xs">
            {currency} · {gt`Per 1M tokens`}
          </div>
        </>
      )}
      {price?.queueNotice && (
        <p data-pac-queue-note>
          {price.queueNotice === "long_queue"
            ? gt`Award has a longer queue. The first token can take 2–5 minutes. Choose Standard for a faster start.`
            : gt`Award rates are subsidized. Requests may queue longer at peak times.`}
        </p>
      )}
      {!phone && price?.contextTokens !== undefined && (
        <div className="mt-1 flex flex-wrap items-baseline justify-between gap-x-1 text-2xs">
          <span>{gt`Context window`}</span>
          <span className="font-medium tabular-nums text-foreground">
            {formatPacTokenWindow(price.contextTokens)}
          </span>
        </div>
      )}
      <RateRows phone={phone} sale={price?.usdPerMillion} official={price?.official} />
      {price?.long && (price.long.usdPerMillion || price.long.official) && (
        <div className="mb-2 border-t border-border/60 pt-1.5">
          <div className="text-2xs font-medium text-foreground">
            {`${gt`Input`} > ${formatPacTokenWindow(price.long.above)}`}
          </div>
          <RateRows phone={phone} sale={price.long.usdPerMillion} official={price.long.official} />
        </div>
      )}
      {price?.dynamicPricing && (
        <p className="mb-1 leading-4">
          <T>
            Rates vary by route. We lock them before each request at or below the official price.
          </T>
        </p>
      )}
      <button
        type="button"
        className="ms-auto flex items-center gap-1 rounded-sm text-2xs hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onClick={() => void ensureLocalApi().shell.openExternal(PAC_WEBSITE_URL + "/router")}
      >
        {gt`Model pricing`}
        <ExternalLinkIcon aria-hidden className="size-3" />
      </button>
    </section>
  );
}
