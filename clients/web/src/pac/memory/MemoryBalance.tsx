import { appUsage } from "../analytics";
import { usePacWorkspaceId } from "../workspaceScope";
import type { PacApiBalance } from "@t3tools/pac-bridge";
import { MEMORY_API, type MemoryQuota } from "@t3tools/pac-contracts";
import { T, useGT, useLocale } from "gt-react";
import { ExternalLinkIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { usageLimitDisplayPercent } from "@t3tools/shared/usageLimits";
import { useClientSettings } from "~/hooks/useSettings";
import { useStableCallback } from "~/hooks/useStableCallback";

import { ensureLocalApi } from "~/localApi";

import { creditFormats } from "../creditFormatting";
import { ApiUsage } from "./ApiUsage";
import { MeterRing } from "../MeterRing";
import { PacliIcon } from "../PacliIcon";
import { ThemeLogo } from "../shell/ThemeLogo";
import { PAC_ROUTER_NAME, PAC_WEBSITE_URL } from "../website";
import { usePacApi, usePacResource, type PacResource } from "../usePacApi";

// Stripe Checkout runs on its own host or on PAC's custom domain set in the Stripe dashboard.
const STRIPE_CHECKOUT_ORIGINS = new Set([
  "https://checkout.stripe.com",
  "https://pay.pac.computer",
]);

export interface BalanceRefresh {
  live?: boolean;
  keepOnError?: boolean;
}

export function useMemoryBalance(
  enabled = true,
  { live = enabled, keepOnError }: BalanceRefresh = {},
) {
  const resource = usePacResource<MemoryQuota>(enabled ? MEMORY_API.quota : null, {
    persist: false,
    reportRefreshErrors: !keepOnError,
    reuseMs: 10_000,
    timeoutMs: 12_000,
  });
  const reload = useStableCallback(resource.reload);
  useBalanceRefresh(enabled && live ? reload : null);
  return resource;
}

export function useBalanceRefresh(reload: (() => void) | null) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refresh shared credit while the account or library is visible
  useEffect(() => {
    if (!reload) return;
    const refresh = () => {
      if (!document.hidden) reload();
    };
    // Electron can stay visible while checkout is open in the browser.
    let away = false;
    const onBlur = () => {
      away = true;
    };
    const onReturn = () => {
      if (document.hidden) return;
      away = false;
      reload();
    };
    const onFocus = () => {
      if (away) onReturn();
    };
    const timer = window.setInterval(refresh, 60_000);
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onReturn);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onReturn);
    };
  }, [reload]);
}

type BalanceResource = Pick<PacResource<MemoryQuota>, "loading" | "data" | "reload"> & {
  readonly error: unknown;
};

export function creditSummary({ data, error }: BalanceResource) {
  if (
    error ||
    !data ||
    (data.state !== "active" && data.state !== "exhausted") ||
    !(data.limitUsd > 0)
  )
    return undefined;
  const left =
    data.state === "exhausted"
      ? 0
      : Math.max(0, Math.min(100, (100 * data.remainingUsd) / data.limitUsd));
  return { balance: data, left };
}

export function CreditRing({ left }: { readonly left: number | undefined }) {
  return (
    <span className="relative grid size-full place-items-center [--meter-ink:var(--color-pac-running-blue)]">
      <MeterRing kind="credit" value={left} />
      <PacliIcon aria-hidden className="absolute size-1/2" />
    </span>
  );
}

export type BalanceLayout = "details" | "pooled" | "popover" | "phone";

export function MemoryBalance({
  resource,
  account,
  readUsage,
  router = false,
  layout = "details",
  compact = false,
}: {
  readonly resource: BalanceResource;
  readonly account?: {
    readonly checkout: () => Promise<string>;
    readonly offer: PacApiBalance | undefined;
  };
  readonly readUsage?: ((days: 1 | 7 | 30) => Promise<unknown>) | undefined;
  readonly router?: boolean;
  readonly layout?: BalanceLayout;
  readonly compact?: boolean;
}) {
  const gt = useGT();
  const api = usePacApi();
  const [opening, setOpening] = useState(false);
  const [failed, setFailed] = useState(false);
  const environmentId = usePacWorkspaceId();
  const checkout = async () => {
    if ((!api && !account) || opening) return;
    const usage = appUsage(environmentId);
    setOpening(true);
    setFailed(false);
    try {
      const url = account
        ? await account.checkout()
        : (await api?.post<{ url: string }>(MEMORY_API.checkout, {}))?.url;
      if (url && STRIPE_CHECKOUT_ORIGINS.has(new URL(url).origin)) {
        await ensureLocalApi().shell.openExternal(url);
        usage.action("credit_checkout_opened");
      } else {
        setFailed(true);
      }
    } catch {
      setFailed(true);
    }
    setOpening(false);
  };
  const { data, loading, reload } = resource;
  const { balance, left = 0 } = creditSummary(resource) ?? {};
  const exhausted = balance?.state === "exhausted";
  const label = gt`API credit`;
  const { creditNumber, creditAmount, formatCredit } = creditFormats(useLocale());
  const remaining = formatCredit(balance?.remainingUsd ?? 0, creditAmount);
  const topUpLabel = account?.offer
    ? gt`Top up` + " · " + creditAmount.format(account.offer.priceCents / 100)
    : gt`Top up`;
  const status =
    !data && loading ? (
      gt`Checking balance…`
    ) : !balance ? (
      gt`Balance unavailable`
    ) : exhausted ? (
      <>
        <span>{gt`Credit used up`}</span> · {remaining}
      </>
    ) : (
      remaining
    );
  const meter = balance && (
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={left}
      aria-valuetext={remaining}
      className="mt-2 h-1.5 overflow-hidden rounded-full bg-foreground/8"
    >
      <div className="h-full rounded-full bg-pac-chart-blue" style={{ width: left + "%" }} />
    </div>
  );
  if (compact)
    return (
      <span
        data-memory-balance="compact"
        className="inline-flex min-w-0 flex-wrap items-baseline gap-x-1 text-xs tabular-nums text-muted-foreground"
      >
        <span>{label}</span>
        <span className={exhausted ? "text-pac-warn" : "font-medium text-foreground"}>
          {status}
        </span>
      </span>
    );
  const refreshButton = (
    <button
      type="button"
      disabled={loading}
      onClick={reload}
      aria-label={gt`Refresh balance`}
      className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-foreground/5 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus disabled:opacity-50 pointer-coarse:size-11"
    >
      <RefreshCwIcon
        aria-hidden
        className={loading ? "size-3.5 motion-safe:animate-spin" : "size-3.5"}
      />
    </button>
  );
  const canTopUp = data && data.state !== "unavailable" && (!account || account.offer?.canBuy);

  if (layout === "popover") {
    const amount = formatCredit(balance?.remainingUsd ?? 0, creditNumber);
    return (
      <div className="flex items-center gap-3 px-3 py-3">
        {balance && (
          <div
            role="meter"
            aria-label={label}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={left}
            aria-valuetext={remaining}
            className="size-10 shrink-0"
          >
            <CreditRing left={left} />
          </div>
        )}
        <div role="status" className="min-w-0 flex-1 text-sm">
          {balance ? (
            <>
              <div className="flex flex-wrap items-baseline gap-x-1.5">
                <span className="text-xl leading-6 font-semibold tabular-nums wrap-anywhere">
                  {amount}
                </span>
                <span className="text-pac-sm font-medium text-pac-muted">USD</span>
              </div>
              <div className={exhausted ? "text-xs text-pac-warn-text" : "text-xs text-pac-muted"}>
                {exhausted ? gt`Credit used up` : gt`${{ remaining: Math.round(left) }}% left`}
              </div>
            </>
          ) : (
            status
          )}
        </div>
        {refreshButton}
      </div>
    );
  }
  const usage = balance && readUsage ? <ApiUsage balance={balance} read={readUsage} /> : null;
  if (layout === "pooled") {
    return (
      <section className="flex flex-col gap-3" aria-label={PAC_ROUTER_NAME}>
        <div className="flex flex-wrap items-center gap-1">
          <h2 className="mr-auto flex items-center gap-2 text-sm font-medium text-foreground">
            <ThemeLogo width={28} />
            {PAC_ROUTER_NAME}
          </h2>
          <button
            type="button"
            className="inline-flex items-center gap-1 rounded-md px-2 text-xs text-muted-foreground hover:text-foreground hover:bg-muted pointer-coarse:min-h-11"
            onClick={() => void ensureLocalApi().shell.openExternal(PAC_WEBSITE_URL + "/router")}
          >
            {gt`Model pricing`}
            <ExternalLinkIcon aria-hidden className="size-3" />
          </button>
          {canTopUp && (
            <button
              type="button"
              disabled={(!api && !account) || opening}
              onClick={() => void checkout()}
              className="inline-flex items-center rounded-md px-2 text-xs text-muted-foreground hover:text-foreground hover:bg-muted disabled:opacity-50 pointer-coarse:min-h-11"
            >
              {topUpLabel}
            </button>
          )}
          <button
            type="button"
            onClick={reload}
            disabled={loading}
            aria-label={gt`Refresh balance`}
            className="inline-grid size-5 place-items-center rounded-md text-muted-foreground hover:text-foreground hover:bg-muted disabled:opacity-50 pointer-coarse:size-11"
          >
            <RefreshCwIcon
              aria-hidden
              className={loading ? "size-3.5 motion-safe:animate-spin" : "size-3.5"}
            />
          </button>
        </div>
        {balance ? (
          <RouterLimit
            left={left}
            remaining={remaining}
            used={formatCredit(balance.spentUsd, creditAmount)}
            total={formatCredit(balance.limitUsd, creditAmount)}
          />
        ) : (
          <div
            role="status"
            className="rounded-lg border border-border/60 p-4 text-sm text-muted-foreground"
          >
            {status}
          </div>
        )}
        {usage}
        {failed && (
          <p
            role="alert"
            className="text-xs text-pac-warn"
          >{gt`Checkout unavailable. Try again later.`}</p>
        )}
      </section>
    );
  }
  return (
    <section
      aria-label={router ? PAC_ROUTER_NAME : label}
      data-memory-balance="details"
      className="min-w-0 py-3 text-sm text-foreground"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="mr-auto flex flex-wrap items-baseline gap-2 font-medium">
          {router && (
            <strong className="inline-flex items-center gap-2">
              <ThemeLogo width={28} />
              {PAC_ROUTER_NAME}
            </strong>
          )}
          <span>{label}</span>
        </span>
        {router && balance && (
          <span className="text-xs text-muted-foreground">{gt`Remaining`}</span>
        )}
        <span role="status" className={exhausted ? "text-pac-warn" : "tabular-nums"}>
          {status}
        </span>
        {refreshButton}
      </div>
      {meter}
      {router && balance && (
        <dl className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-xs tabular-nums">
          <div className="flex gap-1.5">
            <dt className="text-muted-foreground">{gt`All-time usage`}</dt>
            <dd>{formatCredit(balance.spentUsd, creditAmount)}</dd>
          </div>
          <div className="flex gap-1.5">
            <dt className="text-muted-foreground">{gt`Total credit`}</dt>
            <dd>{formatCredit(balance.limitUsd, creditAmount)}</dd>
          </div>
        </dl>
      )}
      <p className="mt-1.5 text-xs leading-5 text-muted-foreground">
        {router
          ? gt`Chat, memory, images and videos share one balance across all your computers.`
          : exhausted || data?.state === "ineligible"
            ? gt`Saved memories are still readable. Automatic organization and semantic search are paused.`
            : gt`Each PAC you buy adds $2. Memory, images and videos share the same API credit.`}
      </p>
      {canTopUp && (
        <button
          type="button"
          disabled={(!api && !account) || opening}
          onClick={() => void checkout()}
          className="mt-2 inline-flex min-h-7 items-center rounded-lg border border-foreground/12 px-2 text-xs font-medium hover:bg-foreground/5 disabled:opacity-50 pointer-coarse:min-h-11"
        >
          {topUpLabel}
        </button>
      )}
      {router && (
        <button
          type="button"
          className="mt-2 inline-flex min-h-7 items-center gap-1 rounded-lg px-2 text-xs font-medium text-pac-chart-blue hover:bg-foreground/5 pointer-coarse:min-h-11"
          onClick={() => void ensureLocalApi().shell.openExternal(PAC_WEBSITE_URL + "/router")}
        >
          {gt`Model pricing`}
          <ExternalLinkIcon aria-hidden className="size-3" />
        </button>
      )}
      {failed && (
        <p
          role="alert"
          className="mt-1 text-xs text-pac-warn"
        >{gt`Checkout unavailable. Try again later.`}</p>
      )}
      {usage}
      <p className="mt-1.5 text-xs leading-5 text-muted-foreground">{gt`Memories stay on your PAC computer. For organization and search, relevant text is sent through LiteLLM to DeepInfra.`}</p>
    </section>
  );
}

/** Discard old IPC responses when the active account or quota source changes. */
export function useAccountApiBalance(
  email: string | undefined,
  read: (() => Promise<PacApiBalance>) | undefined,
  { live = true, keepOnError }: BalanceRefresh = {},
) {
  const [result, setResult] = useState<{ email: string; data: PacApiBalance | undefined }>();
  if (result && result.email !== email) setResult(undefined);
  const [loading, setLoading] = useState(false);
  const request = useRef(0);
  const lastRead = useRef(0);
  const reload = useStableCallback(() => {
    if (!email || !read) return;
    lastRead.current = performance.now();
    const current = ++request.current;
    setLoading(true);
    const finish = (data: PacApiBalance | undefined) => {
      if (current !== request.current) return;
      setResult((previous) =>
        !data && keepOnError && previous?.email === email ? previous : { email, data },
      );
      setLoading(false);
    };
    void read().then(finish, () => finish(undefined));
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- read account credit on login and invalidate stale IPC replies
  useEffect(() => {
    if (email && read) reload();

    return () => {
      request.current++;
    };
  }, [email, read, reload]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- catch up immediately if the desktop was parked for a full refresh interval.
  useEffect(() => {
    if (live && email && read && performance.now() - lastRead.current >= 60_000) reload();
  }, [live, email, read, reload]);
  useBalanceRefresh(live && email && read ? reload : null);
  return {
    data: result?.email === email ? result?.data : undefined,
    loading: loading || !result || result.email !== email,
    error: null,
    reload,
  };
}

// Match UsageLimitsPooled's single-column window. Prepaid credit has no
// automatic refill time, so there is no pace marker or reset countdown.
function RouterLimit({
  left,
  remaining,
  used,
  total,
}: {
  readonly left: number;
  readonly remaining: string;
  readonly used: string;
  readonly total: string;
}) {
  const gt = useGT();
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const displayed = usageLimitDisplayPercent(left, showUsed);
  const label = gt`API credit`;
  return (
    <div className="grid items-center gap-x-6 gap-y-3 rounded-lg border border-border/60 p-4 md:grid-cols-[11rem_minmax(0,1fr)]">
      <div className="flex flex-col gap-1">
        <span className="text-sm font-medium text-foreground">{label}</span>
        <span className="flex items-baseline gap-2">
          <span className="text-3xl font-semibold text-foreground tabular-nums">
            {Math.round(displayed)}%
          </span>
          <span className="text-sm text-muted-foreground">
            {showUsed ? (
              <T context="consumed usage percentage">used</T>
            ) : (
              <T context="remaining usage percentage">left</T>
            )}
          </span>
        </span>
      </div>
      <div className="@container/pool min-w-0">
        <div
          role="meter"
          aria-label={showUsed ? gt`All-time usage` : gt`Remaining`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={displayed}
          aria-valuetext={showUsed ? used : remaining}
          className="relative h-5 overflow-hidden rounded-md bg-muted @2xl/pool:h-8"
        >
          <div
            className="absolute inset-y-0 left-0 rounded-md bg-pac-chart-blue opacity-35"
            style={{ width: displayed + "%" }}
          />
          <div
            aria-hidden
            className="absolute inset-y-0 right-0 text-pac-chart-blue opacity-20"
            style={{
              width: 100 - displayed + "%",
              backgroundImage:
                "repeating-linear-gradient(135deg, transparent 0 1px, currentColor 1px 2px, transparent 2px 50%)",
              backgroundSize: "7px 7px",
            }}
          />
        </div>
        <dl className="relative mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums @2xl/pool:-mt-8 @2xl/pool:h-8 @2xl/pool:justify-end @2xl/pool:pr-2 @2xl/pool:text-2xs">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-sm text-foreground @2xl/pool:bg-background/85 @2xl/pool:px-1.5 @2xl/pool:py-0.5">
            <dt>{showUsed ? gt`All-time usage` : gt`Remaining`}</dt>
            <dd>{showUsed ? used : remaining}</dd>
            <dt className="sr-only">{gt`Total credit`}</dt>
            <dd>/ {total}</dd>
            <dt>· {showUsed ? gt`Remaining` : gt`All-time usage`}</dt>
            <dd>{showUsed ? remaining : used}</dd>
          </div>
        </dl>
      </div>
    </div>
  );
}
