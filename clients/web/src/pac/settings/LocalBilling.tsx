
import { useGT, useLocale } from "gt-react";
import { useState, useEffect } from "react";
import { randomUUID } from "~/lib/utils";
import { Input } from "~/components/ui/input";
import { SettingsBlock, SettingsLine, PillButton, InlineError } from "./ui";

interface Entry {
  id: string;
  kind: "订阅" | "账单";
  title: string;
  amount: number;
  currency: string;
  date: string;
  period: "" | "每月" | "每年" | "每周";
}

export function LocalBilling({ email }: { email: string }) {
  const prefix = "pac:personal-billing:" + encodeURIComponent(email) + ":";
  return <BillingRecords key={prefix} prefix={prefix} />;
}

function readEntries(prefix: string): { entries: Entry[]; error: unknown } {
  try {
    const rows: Entry[] = [];
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(prefix)) continue;
      const row: Entry = JSON.parse(localStorage.getItem(key) ?? "null");
      if (
        row &&
        key === prefix + row.id &&
        typeof row.amount === "number" &&
        ["CNY", "USD", "EUR"].includes(row.currency)
      )
        rows.push(row);
    }
    return { entries: rows.sort((a, b) => b.date.localeCompare(a.date)), error: null };
  } catch (cause) {
    return { entries: [], error: cause };
  }
}

function BillingRecords({ prefix }: { prefix: string }) {
  const gt = useGT();
  const locale = useLocale();
  const [{ entries, error }, setRecords] = useState(() => readEntries(prefix));
  const [kind, setKind] = useState<Entry["kind"] | "">("");
  const kinds = { 订阅: gt`Subscription`, 账单: gt`Bill` };
  const periods = { 每月: gt`Monthly`, 每年: gt`Yearly`, 每周: gt`Weekly` };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Sync this account's records with localStorage writes in other windows.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (
        event.storageArea === localStorage &&
        (event.key === null || event.key.startsWith(prefix))
      )
        setRecords(readEntries(prefix));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [prefix]);
  return (
    <SettingsBlock
      title={gt`Local subscriptions and bills`}
      action={
        <PillButton onClick={() => setKind(kind ? "" : "订阅")}>
          {kind ? (gt`Cancel`) : gt`Add record`}
        </PillButton>
      }
    >
      <p className="py-3 text-sm text-muted-foreground">
        {gt`Record other subscriptions and expenses here. Only this account on this computer can see them.`}
      </p>
      {kind && (
        <form
          className="flex flex-wrap items-end gap-3 py-3 text-sm"
          onSubmit={(e) => {
            e.preventDefault();
            const form = new FormData(e.currentTarget);
            const title = String(form.get("title")).trim();
            if (!title) return;
            const row: Entry = {
              id: randomUUID(),
              kind,
              title,
              amount: Number(form.get("amount")),
              currency: String(form.get("currency")),
              date: String(form.get("date")),
              period: kind === "订阅" ? (String(form.get("period")) as Entry["period"]) : "",
            };
            try {
              localStorage.setItem(prefix + row.id, JSON.stringify(row));
              setKind("");
              setRecords(readEntries(prefix));
            } catch (cause) {
              setRecords({ entries, error: cause });
            }
          }}
        >
          <label>
            {gt`Type`}
            <select
              className="block bg-background"
              value={kind}
              onChange={(e) => setKind(e.target.value === "订阅" ? "订阅" : "账单")}
            >
              <option value="订阅">{kinds["订阅"]}</option>
              <option value="账单">{kinds["账单"]}</option>
            </select>
          </label>
          <label>
            {gt`Service name`}
            <Input required name="title" maxLength={100} />
          </label>
          <label>
            {gt`Billing amount`}
            <Input required name="amount" type="number" min="0" step="0.01" />
          </label>
          <label>
            {gt`Currency`}
            <select className="block bg-background" name="currency">
              <option>CNY</option>
              <option>USD</option>
              <option>EUR</option>
            </select>
          </label>
          {kind === "订阅" && (
            <label>
              {gt`Billing cycle`}
              <select className="block bg-background" name="period">
                <option value="每月">{periods["每月"]}</option>
                <option value="每年">{periods["每年"]}</option>
                <option value="每周">{periods["每周"]}</option>
              </select>
            </label>
          )}
          <label>
            {kind === "订阅" ? gt`Next renewal` : gt`Billing date`}
            <Input required type="date" name="date" />
          </label>
          <PillButton type="submit">{gt`Save`}</PillButton>
        </form>
      )}
      <InlineError error={error} />
      {entries.map((row) => (
        <SettingsLine
          key={row.id}
          title={row.title}
          description={[kinds[row.kind], row.period && periods[row.period], row.date]
            .filter(Boolean)
            .join(" · ")}
          control={
            <div className="flex items-center gap-2">
              {new Intl.NumberFormat(locale, {
                style: "currency",
                currency: row.currency,
              }).format(row.amount)}
              <PillButton
                tone="ghost"
                aria-label={gt`Delete ${{ title: row.title }}`}
                onClick={() => {
                  try {
                    localStorage.removeItem(prefix + row.id);
                    setRecords(readEntries(prefix));
                  } catch (cause) {
                    setRecords({ entries, error: cause });
                  }
                }}
              >
                {gt`Delete`}
              </PillButton>
            </div>
          }
        />
      ))}
    </SettingsBlock>
  );
}
