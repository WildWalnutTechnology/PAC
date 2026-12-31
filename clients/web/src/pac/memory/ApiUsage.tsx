import * as Schema from "effect/Schema";
import { useGT, useLocale } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { creditFormats } from "../creditFormatting";
import { PacSelect } from "../settings/ui";
import { useEffect, useRef, useState } from "react";

type Period = 1 | 7 | 30;
const point = { model: Schema.String, costUsd: Schema.Finite };
const metrics = { ...point, input: Schema.Int, cached: Schema.Int, output: Schema.Int };
const Report = Schema.Struct({
  since: Schema.Int,
  until: Schema.optional(Schema.Int),
  bucketMs: Schema.optional(Schema.Int),
  series: Schema.optional(Schema.Array(Schema.Struct({ ...point, at: Schema.Int }))),
  models: Schema.Array(Schema.Struct({ ...metrics, requests: Schema.Int })),
  recent: Schema.Array(Schema.Struct({ ...metrics, at: Schema.Int })),
});
type Usage = typeof Report.Type;
export const isApiUsageReport = Schema.is(Report);

function useUsageFormats() {
  const locale = useLocale();
  const { charge, total, formatCredit } = creditFormats(locale);
  const day = new Intl.DateTimeFormat(locale, { month: "numeric", day: "numeric" });
  const hour = new Intl.DateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  return {
    locale,
    day,
    hour,
    stamp: (time: number) => day.format(time) + " " + hour.format(time),
    money: charge.format,
    summary: (value: number) => formatCredit(value, total),
  };
}

export function ApiUsage({
  read,
  balance,
}: {
  read: (days: Period) => Promise<unknown>;
  balance: object;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [days, setDays] = useState<Period>(30);
  const [filter, setFilter] = useState("");
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<{
    balance: object;
    days: Period;
    retry: number;
    data: Usage | null;
  }>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follow balance refreshes and discard late replies from a previous window
  useEffect(() => {
    if (!open) return;
    let active = true;
    function finish(value: unknown) {
      if (active) setResult({ days, balance, retry, data: isApiUsageReport(value) ? value : null });
    }
    void read(days).then(finish, () => finish(null));
    return () => {
      active = false;
    };
  }, [open, days, balance, read, retry]);
  const data = result?.days === days && result.retry === retry ? result.data : undefined;
  return (
    <div
      aria-busy={open && (data === undefined || result?.balance !== balance)}
      className="@container my-5 min-w-0 rounded-2xl border border-foreground/10 bg-background px-4 py-4 text-xs tabular-nums sm:px-5"
    >
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="-mx-1 flex items-center gap-1 rounded-md px-1 py-1 text-sm font-medium pointer-coarse:min-h-11"
        >
          <ChevronRightIcon
            aria-hidden
            className={
              "size-4 text-muted-foreground transition-transform motion-reduce:transition-none " +
              (open ? "rotate-90" : "")
            }
          />
          {gt`API usage`}
        </button>
        {open && (
          <div className="flex rounded-lg bg-foreground/5 p-0.5">
            {([1, 7, 30] as const).map((d) => (
              <button
                key={d}
                type="button"
                aria-pressed={days === d}
                onClick={() => setDays(d)}
                className="rounded-md px-3 py-1.5 text-muted-foreground hover:text-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm pointer-coarse:min-h-11"
              >
                {d === 1 ? gt`24 hours` : d === 7 ? gt`7 days` : gt`30 days`}
              </button>
            ))}
          </div>
        )}
      </div>
      {!open ? null : data === undefined ? (
        <p className="py-4 text-muted-foreground">{gt`Loading usage…`}</p>
      ) : data === null ? (
        <p className="py-3 text-muted-foreground">
          {gt`Usage unavailable`}{" "}
          <button
            type="button"
            className="text-pac-chart-blue"
            onClick={() => setRetry(retry + 1)}
          >{gt`Retry`}</button>
        </p>
      ) : (
        <UsageDetails key={days} data={data} days={days} filter={filter} setFilter={setFilter} />
      )}
    </div>
  );
}

const palette = [
  "bg-pac-chart-blue",
  "bg-pac-chart-blue/40",
  "bg-pac-chart-cyan",
  "bg-pac-chart-cyan/45",
  "bg-pac-chart-neutral/75",
];
const otherColor = "bg-pac-chart-neutral/25";
function UsageDetails({
  data,
  days,
  filter,
  setFilter,
}: {
  data: Usage;
  days: Period;
  filter: string;
  setFilter: (model: string) => void;
}) {
  const gt = useGT();
  const { locale, summary, stamp, money } = useUsageFormats();
  const ranked = data.models.toSorted((a, b) => b.costUsd - a.costUsd);
  const models = ranked.filter((m) => !filter || m.model === filter);
  const options = ranked.map((m) => ({ value: m.model, label: m.model }));
  if (filter && !models.length) options.push({ value: filter, label: filter });
  const partial = data.until !== undefined && data.since > data.until - days * 86400000;
  const sum = (field: "costUsd" | "requests" | "input" | "cached" | "output") =>
    models.reduce((n, m) => n + m[field], 0);
  const recent = data.recent.filter((m) => !filter || m.model === filter);
  const headings = [
    gt`Model`,
    gt`Cost (USD)`,
    gt`Requests`,
    gt`Uncached input`,
    gt`Cache reads`,
    gt`Output`,
  ];

  return (
    <>
      <div className="mt-5 flex flex-wrap items-start justify-between gap-4">
        <dl className="flex flex-wrap gap-y-3 divide-x divide-foreground/10">
          {[
            [gt`Cost (USD)`, summary(sum("costUsd"))],
            [gt`Requests`, sum("requests").toLocaleString(locale)],
            [gt`Tokens`, (sum("input") + sum("output")).toLocaleString(locale)],
          ].map(([label, value]) => (
            <div key={label} className="px-3 first:pl-0 last:pr-0 @lg:px-6">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="mt-1 text-base font-semibold tracking-tight @lg:text-xl">{value}</dd>
            </div>
          ))}
        </dl>
        <div className="self-center">
          <PacSelect
            label={gt`Model`}
            value={filter}
            onChange={setFilter}
            options={[{ value: "", label: gt`All models` }, ...options]}
          />
        </div>
      </div>
      {partial && (
        <p className="mt-4 text-muted-foreground">
          {gt`Earlier charges are included in all-time usage. Detailed records start on`}{" "}
          {stamp(data.since)}
        </p>
      )}
      {!models.length ? (
        <p className="py-4 text-muted-foreground">{gt`No requests in this period`}</p>
      ) : (
        <>
          <CostChart key={filter} data={data} days={days} filter={filter} models={models} />
          <div
            className="mt-5 overflow-x-auto"
            role="region"
            aria-label={gt`API usage`}
            tabIndex={0}
          >
            <table className="w-full whitespace-nowrap text-right [&_th]:font-normal [&_th]:text-muted-foreground [&_tr]:border-b [&_tr]:border-foreground/8 [&_tr>*]:py-3 [&_tr>*+*]:pl-4">
              <thead>
                <tr>
                  {headings.map((h, i) => (
                    <th className={i === 0 ? "text-left" : ""} key={h}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {models.map((m, i) => (
                  <tr key={m.model}>
                    <td className="text-left font-medium">
                      <span
                        className={
                          "mr-2 inline-block size-2 rounded-sm " + (palette[i] ?? otherColor)
                        }
                      />
                      {m.model}
                    </td>
                    <td className="font-medium">{money(m.costUsd)}</td>
                    <td>{m.requests.toLocaleString(locale)}</td>
                    <td>{(m.input - m.cached).toLocaleString(locale)}</td>
                    <td>{m.cached.toLocaleString(locale)}</td>
                    <td>{m.output.toLocaleString(locale)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <details className="group mt-4">
            <summary className="flex cursor-pointer list-none items-center gap-1 text-muted-foreground hover:text-foreground">
              <ChevronRightIcon aria-hidden className="size-3.5 group-open:rotate-90" />
              {gt`Recent requests (latest 50 across models)`} · {recent.length}
            </summary>
            <div className="max-h-64 overflow-auto">
              {recent.map((m, i) => (
                <div
                  // oxlint-disable-next-line react/no-array-index-key -- simultaneous requests have no ID and rows are stateless
                  key={m.at + "-" + i}
                  className="flex flex-wrap justify-between gap-2 border-b border-foreground/8 py-2"
                >
                  <span>
                    {stamp(m.at)} · {m.model}
                  </span>
                  <span>{money(m.costUsd)}</span>
                  <span className="w-full text-muted-foreground">
                    {headings[3]} {(m.input - m.cached).toLocaleString(locale)} · {headings[4]}{" "}
                    {m.cached.toLocaleString(locale)} · {headings[5]}{" "}
                    {m.output.toLocaleString(locale)}
                  </span>
                </div>
              ))}
            </div>
          </details>
        </>
      )}
    </>
  );
}

function CostChart({
  data,
  days,
  filter,
  models,
}: {
  data: Usage;
  days: Period;
  filter: string;
  models: Usage["models"];
}) {
  const gt = useGT();
  const { stamp, money, day, hour } = useUsageFormats();
  const [hover, setHover] = useState<number>();
  const [pinned, pin] = useState<number>();
  const dragged = useRef(false);
  const selected = pinned ?? hover;
  const names = models.slice(0, palette.length).map((m) => m.model);
  const other = gt`Other`;
  if (models.length > palette.length) names.push(other);
  const { until, since, series, bucketMs } = data;
  if (!until || !series || bucketMs !== (days === 1 ? 3600000 : 86400000))
    return <p className="text-muted-foreground">{gt`Time breakdown unavailable`}</p>;
  const start = until - days * 86400000;
  const buckets = Array.from({ length: days === 1 ? 24 : days }, (_, i) => ({
    at: start + i * bucketMs,
    total: 0,
    items: names.map((model) => ({ model, costUsd: 0 })),
  }));
  for (const item of series) {
    if (filter && filter !== item.model) continue;
    const bucket = buckets[(item.at - start) / bucketMs];
    if (!bucket) continue;
    bucket.total += item.costUsd;
    const index = names.indexOf(item.model);
    const group = bucket.items[index === -1 ? palette.length : index];
    if (group) group.costUsd += item.costUsd;
  }
  const visible = buckets.filter((b) => b.at + bucketMs > since || b.total > 0);
  const peak = visible.reduce((best, b) => (best && best.total >= b.total ? best : b), visible[0]);
  if (!peak) return null;
  const active = selected === undefined ? undefined : visible[selected];
  const range = (at: number) => stamp(Math.max(since, at)) + " – " + stamp(at + bucketMs);
  const unit = 10 ** Math.floor(Math.log10(peak.total / 4 || 1));
  const step = Math.ceil(peak.total / 4 / unit) * unit;
  const colors = new Map(names.map((model, i) => [model, palette[i] ?? otherColor]));
  const labelEvery = Math.ceil(visible.length / (days === 7 ? 7 : 6));
  return (
    <div className="mt-6">
      <div className="mb-4 flex flex-wrap justify-between gap-1 text-muted-foreground">
        <span>{days === 1 ? gt`Hourly cost (USD)` : gt`Rolling 24-hour cost (USD)`}</span>
        <span>
          {stamp(since)} – {stamp(until)}
        </span>
      </div>
      <div className="flex h-44 gap-3 pt-2">
        <div className="relative text-right text-2xs text-muted-foreground">
          {(step ? [4, 3, 2, 1, 0] : [0]).map((n) => (
            <div
              key={n}
              style={{ bottom: n * 25 + "%" }}
              className="absolute right-0 translate-y-1/2 whitespace-nowrap"
            >
              {money(n * step)}
            </div>
          ))}
          <span aria-hidden className="invisible">
            {money(step * 4)}
          </span>
        </div>
        <div
          className="relative flex min-w-0 flex-1 touch-pan-y"
          onPointerDown={() => {
            dragged.current = false;
          }}
          onPointerMove={(event) => {
            if (event.pointerType === "mouse" || !event.buttons) return;
            const rect = event.currentTarget.getBoundingClientRect();
            const index = Math.floor(((event.clientX - rect.left) / rect.width) * visible.length);
            dragged.current = true;
            pin(Math.max(0, Math.min(visible.length - 1, index)));
          }}
          onPointerLeave={() => setHover(undefined)}
          onBlur={(event) => {
            setHover(undefined);
            if (!event.currentTarget.contains(event.relatedTarget)) pin(undefined);
          }}
        >
          {[0, 1, 2, 3, 4].map((n) => (
            <span
              key={n}
              className="absolute inset-x-0 border-t border-dashed border-foreground/10 first:border-solid"
              style={{ bottom: n * 25 + "%" }}
            />
          ))}
          {visible.map((b, i) => (
            <button
              key={b.at}
              type="button"
              aria-label={range(b.at) + " · " + money(b.total)}
              aria-pressed={active === b}
              onPointerEnter={(event) => {
                if (event.pointerType === "mouse") setHover(i);
              }}
              onFocus={(event) => {
                if (event.currentTarget.matches(":focus-visible")) {
                  pin(undefined);
                  setHover(i);
                }
              }}
              onClick={(event) => {
                if (event.detail && dragged.current) return;
                setHover(undefined);
                pin((current) => (current === i ? undefined : i));
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  pin(undefined);
                  setHover(undefined);
                }
              }}
              className="relative flex min-w-0 flex-1 items-end justify-center rounded-t-md hover:bg-foreground/5"
            >
              <span
                className="flex w-3/4 max-w-12 flex-col-reverse overflow-hidden rounded-t-sm transition-opacity motion-reduce:transition-none @lg:rounded-t-md"
                style={{
                  height: b.total ? (b.total / (4 * step)) * 100 + "%" : 0,
                  opacity: active && active !== b ? 0.48 : 1,
                }}
              >
                {b.items
                  .filter((item) => item.costUsd > 0)
                  .map((item) => (
                    <span
                      key={item.model}
                      className={colors.get(item.model)}
                      style={{ height: b.total ? (100 * item.costUsd) / b.total + "%" : 0 }}
                    />
                  ))}
              </span>
              {i % labelEvery === 0 && (
                <span
                  className={
                    "absolute top-full mt-2 text-2xs text-muted-foreground " +
                    (i % (labelEvery * 2) ? "hidden @md:block" : "")
                  }
                >
                  {(days === 1 ? hour : day).format(Math.max(b.at, since))}
                </span>
              )}
            </button>
          ))}
          {active && selected !== undefined && (
            <div
              className="pointer-events-none absolute top-0 z-10 max-w-full rounded-xl border border-foreground/10 bg-popover p-3 text-popover-foreground shadow-lg"
              style={selected < visible.length / 2 ? { right: 0 } : { left: 0 }}
            >
              <div className="text-muted-foreground">{range(active.at)}</div>
              <strong className="my-1 block text-base">{money(active.total)}</strong>
              {active.items
                .filter((m) => m.costUsd > 0)
                .map((m) => (
                  <div className="mt-1 break-all" key={m.model}>
                    <span
                      className={"mr-2 inline-block size-2 rounded-sm " + colors.get(m.model)}
                    />
                    {m.model} · {money(m.costUsd)}
                  </div>
                ))}
            </div>
          )}
        </div>
      </div>
      <div className="h-3" />
      {models.length > palette.length && (
        <div className="mt-4 flex items-center gap-2 text-muted-foreground">
          <span className={"size-2 rounded-sm " + otherColor} />
          {other} · {models.length - palette.length} {gt`Models`}
        </div>
      )}
    </div>
  );
}
