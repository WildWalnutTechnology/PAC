

import { useNowAfter } from "~/hooks/useDeadline";
import { orderPath, useOrderMessages } from "../account/computerLabels";
import { appUsage } from "../analytics";
import { usePacWorkspaceId } from "../workspaceScope";
import { PacMorphIcon } from "../PacMorphIcon";
import type { PacAccountComputer, PacAccountDetails, PacInvoices } from "@t3tools/pac-bridge";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useLocale } from "gt-react";
import { ArrowLeftIcon, ExternalLinkIcon, FileTextIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { SettingsSearchTarget } from "~/components/settings/settingsLayout";
import { Dialog, DialogDescription, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { Spinner } from "~/components/ui/spinner";
import { ensureLocalApi } from "~/localApi";

import { ProfileSocial } from "./ProfileSocial";
import "./profile.css";
import { LocalBilling } from "./LocalBilling";
import { PAC_WEBSITE_URL } from "../account/PacFirstRun";

import { pacBridge, usePacSnapshot } from "../account/pacAccountStore";
import { refreshAccountDetails, useAccountDetails } from "../account/useAccountDetails";
import { pacPagePath } from "../pages.logic";
import { isPacWeb } from "../product";
import { signOutWebComputer, webComputerOrigin } from "../web/browserSession";
import { usePacComputer } from "../usePacApi";
import { PacRouterUsage } from "../memory/PacRouterUsage";
import { usePacCompact } from "../shell/pacPhone";

import { billingPeriod, formatMoney, subscriptionState } from "./account.logic";
import type { PacSettingsPageProps } from "./index";
import {
  InlineError,
  PillButton,
  ScopeTag,
  SettingsBlock,
  SettingsLine,
  SettingsPageBody,
  StatusText,
} from "./ui";

const openExternal = (url: string) => void ensureLocalApi().shell.openExternal(url);
const longDate = (at: number, locale: string) =>
  new Date(at).toLocaleDateString(locale, { year: "numeric", month: "long", day: "numeric" });

export default function AccountPage({ rest }: PacSettingsPageProps) {
  const gt = useGT();
  const navigate = useNavigate();
  const phone = usePacCompact();
  const { computer } = usePacComputer();
  const snapshot = usePacSnapshot();
  const pending = snapshot?.pendingComputers ?? [];
  const orderMessages = useOrderMessages(pending);
  const bridge = pacBridge();
  const { details, error: detailsError } = useAccountDetails();
  const [error, setError] = useState<unknown>(null);
  const [authPending, setAuthPending] = useState(false);
  const account = snapshot?.account ?? null;
  const user = account?.status === "signed-in" ? account.user : null;
  const restoring = bridge !== null && (!account || account.status === "restoring");
  const signingIn = authPending || account?.status === "signing-in";
  const web = isPacWeb();
  const openSite = (path: string) => {
    setError(null);
    appUsage(computer?.environmentId ?? null).action(
      path === "/computers/new" ? "computer_add_requested" : "computer_management_requested",
    );
    void ensureLocalApi().shell.openExternal(`${PAC_WEBSITE_URL}${path}`).catch(setError);
  };
  const overview = false;
  const profile = !!user && rest === "profile";
  const billingPage = rest === "billing";
  const billing = !profile && (true);
  const title = gt({ context: "PAC settings section" })`Account & subscription`;


  const signIn = user ? null : restoring ? (
    <Spinner size="sm" />
  ) : bridge ? (
    <PillButton
      tone="primary"
      disabled={authPending}
      onClick={() => {
        setError(null);
        setAuthPending(true);
        void bridge
          .signIn()
          .catch(setError)
          .finally(() => setAuthPending(false));
      }}
    >
      {authPending
        ? gt`Signing in…`
        : signingIn
          ? gt`Open the browser again`
          : billingPage
            ? gt`Sign in to view invoices`
            : gt`Sign in with browser`}
    </PillButton>
  ) : (
    <PillButton tone="primary" onClick={() => openSite("/computers")}>
      <ExternalLinkIcon />
      {billingPage
        ? gt`Open PAC website`
        : web
          ? gt`Manage subscriptions`
          : gt`Sign in on the PAC website`}
    </PillButton>
  );
  const bills = <BillHistory billing={details?.billing} />;

  return (
    <SettingsPageBody
      title={profile ? gt`Account information` : title}
      tag={<ScopeTag scope="account" computer={computer} />}
      actions={
        profile && !phone ? (
          <PillButton
            tone="ghost"
            onClick={() => void navigate({ to: pacPagePath("settings", "account") })}
          >
            <ArrowLeftIcon />
            {gt`Back`}
          </PillButton>
        ) : null
      }
    >
      <div
        key={user?.email}
        data-pac-profile-body={profile ? "" : undefined}
        className="flex min-w-0 flex-col gap-5"
      >
        {user && (true) && (
          <ProfileSocial
            user={user}
            onOpen={
              profile
                ? undefined
                : () => void navigate({ to: pacPagePath("settings", "account/profile") })
            }
          />
        )}
        {!user && !billingPage && (
          <SettingsLine
            title={
              restoring
                ? gt`Reading account…`
                : web
                  ? gt`Signed in`
                  : signingIn
                    ? gt`Signing in…`
                    : gt`Not signed in`
            }
            description={
              restoring
                ? null
                : web
                  ? window.location.hostname
                  : bridge
                    ? gt`Sign in to manage your profile, subscriptions and bills.`
                    : gt`Sign in on the PAC website to view your computers and manage subscriptions.`
            }
            control={signIn}
          />
        )}
        <InlineError error={error ?? account?.error} />

        {billing && (user || billingPage) ? (
          <SettingsBlock
            id="subscriptions"
            title={(gt`Subscriptions & bills`)}
            action={
              (user) && (
                <PillButton tone="ghost" onClick={() => openSite("/computers")}>
                  <ExternalLinkIcon />
                  <T>Manage subscriptions</T>
                </PillButton>
              )
            }
          >
            {!user ? (
              <SettingsLine
                id="bills"
                title={gt`Bill history`}
                description={
                  restoring
                    ? gt`Reading account…`
                    : !bridge
                      ? gt`On the PAC website, sign in and choose Billing to view your invoices.`
                      : signingIn
                        ? gt`Signing in…`
                        : gt`See and download your invoices.`
                }
                control={signIn}
              />
            ) : (
              <>
                {billingPage && bills}
                {details === null && detailsError === null ? (
                  <SettingsLine
                    title={gt`Reading subscriptions…`}
                    control={<Spinner size="sm" />}
                  />
                ) : null}
                {pending.map((order) => {
                  const { status, detail } = orderMessages(order);
                  return (
                    <SettingsLine
                      key={order.id}
                      title={order.label || gt`New computer`}
                      description={detail}
                      control={
                        <PillButton onClick={() => openSite(orderPath(order))}>
                          {status} <ExternalLinkIcon />
                        </PillButton>
                      }
                    />
                  );
                })}
                {details && (
                  <SubscriptionList
                    computers={details.computers.filter(
                      (computer) => !pending.some((order) => order.id === computer.id),
                    )}
                  />
                )}
                {details !== null &&
                detailsError === null &&
                details.computers.length === 0 &&
                pending.length === 0 ? (
                  <SettingsLine
                    title={gt`No cloud computer yet`}
                    control={
                      <PillButton onClick={() => openSite("/computers/new")}>
                        <T>Buy a computer</T>
                      </PillButton>
                    }
                  />
                ) : null}
                {detailsError ? (
                  <SettingsLine
                    title={
                      details?.computers.length
                        ? gt`Couldn't refresh subscriptions. Showing the last saved details.`
                        : gt`Couldn't read subscriptions.`
                    }
                    control={<PillButton onClick={refreshAccountDetails}>{gt`Retry`}</PillButton>}
                  />
                ) : null}
                {!billingPage && bills}
              </>
            )}
          </SettingsBlock>
        ) : null}
        {!profile && (user || web) && (true) && (
          <SettingsSearchTarget id="api-credit" className="min-w-0 has-[>:only-child]:hidden">
            <div data-settings-scroll-target="" />
            <PacRouterUsage />
          </SettingsSearchTarget>
        )}
        {billing && user && <LocalBilling email={user.email} />}
        {!profile && !overview && web && (
          <PillButton
            className="self-start"
            tone="ghost"
            disabled={authPending}
            onClick={async () => {
              if (
                webComputerOrigin() &&
                !(await ensureLocalApi().dialogs.confirm(
                  gt`Sign out of this computer and the PAC website?`,
                ))
              )
                return;
              setError(null);
              setAuthPending(true);
              void signOutWebComputer()
                .catch(setError)
                .finally(() => setAuthPending(false));
            }}
          >
            <T>Sign out</T>
          </PillButton>
        )}
        {!profile && !overview && !web && user && bridge && (
          <PillButton
            className="self-start"
            tone="ghost"
            onClick={() => bridge.signOut().catch(setError)}
          >
            <T>Sign out</T>
          </PillButton>
        )}
      </div>
    </SettingsPageBody>
  );
}

const subscriptionOrder = { review: 0, "past-due": 0, ending: 1, active: 2, manual: 3 };

function SubscriptionList({ computers }: { readonly computers: readonly PacAccountComputer[] }) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const ordered = computers.toSorted(
    (a, b) =>
      subscriptionOrder[subscriptionState(a)] - subscriptionOrder[subscriptionState(b)] ||
      (a.renewsAt ?? Number.MAX_SAFE_INTEGER) - (b.renewsAt ?? Number.MAX_SAFE_INTEGER),
  );
  const visible = expanded ? ordered : ordered.slice(0, 2);
  return (
    <>
      {visible.map((entry) => (
        <SubscriptionLine key={entry.id} computer={entry} />
      ))}
      {ordered.length > 2 && (
        <PillButton
          tone="ghost"
          className="my-1 self-center"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? gt`Show less` : gt`Show all ${{ count: ordered.length }}`}
          <PacMorphIcon name={expanded ? "down" : "right"} />
        </PillButton>
      )}
    </>
  );
}

function SubscriptionLine(props: { readonly computer: PacAccountComputer }) {
  const gt = useGT();
  const locale = useLocale();
  const { computer } = props;
  const environmentId = usePacWorkspaceId();
  const state = subscriptionState(computer);
  const now = useNowAfter(computer.prepaidRenewBy ?? computer.nextChargeAt ?? null);
  const period = billingPeriod(computer);
  const periodText =
    period === null
      ? null
      : computer.billingMode === "prepaid"
        ? new Intl.NumberFormat(locale, {
            style: "unit",
            unit: period.kind,
            unitDisplay: "long",
          }).format(period.count)
        : period.kind === "month"
          ? period.count === 1
            ? gt`Billed monthly`
            : gt`Billed every ${{ count: period.count }} months`
          : period.count === 1
            ? gt`Billed yearly`
            : gt`Billed every ${{ count: period.count }} years`;
  const price =
    computer.amount === null ? null : formatMoney(computer.amount, computer.currency, locale);
  const plan = [computer.productName !== computer.label && computer.productName, periodText, price]
    .filter(Boolean)
    .join(" · ");
  const date = computer.renewsAt === null ? null : longDate(computer.renewsAt, locale);
  const timestamp = (time: number) => new Date(time).toLocaleString(locale);
  const paid = date
    ? gt`Paid through ${{ date }}.`
    : gt`Check the date and payment details on the PAC website.`;
  const description = () => {
    if (state === "manual") return gt`Your provider manages billing for this computer.`;
    if (state === "review") return gt`Billing is under review. Do not pay again.`;
    if (state === "ending") {
      if (computer.billingState === "deletion" && date)
        return gt`Ends on ${{ date }}. The computer and its data are removed then.`;
      return gt`Renewal is off. Check billing for backup availability after expiry.`;
    }
    if (state === "past-due") return gt`Payment needs your attention`;
    if (computer.billingMode === "prepaid") {
      const by = computer.prepaidRenewBy;
      if (!by) return gt`Prepaid. Renew manually.`;
      return by > now
        ? gt`Prepaid. Renew manually before ${{ date: timestamp(by) }} to keep this computer.`
        : gt`The renewal deadline has passed. Check the order before paying again.`;
    }
    if (computer.billingMode === "subscription") {
      const next = computer.nextChargeAt;
      return next && next > now
        ? gt`Next automatic charge on ${{ date: timestamp(next) }}.`
        : gt`Automatic renewal`;
    }
    return null;
  };
  const when = [
    state !== "manual" &&
      !(state === "ending" && computer.billingState === "deletion" && date) &&
      paid,
    description(),
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <SettingsLine
      title={
        <span className="flex flex-wrap items-baseline gap-x-2">
          <span>{computer.label}</span>
          {plan && <span className="text-xs font-normal text-muted-foreground">{plan}</span>}
        </span>
      }
      description={when}
      control={
        <>
          <StatusText tone={state === "active" ? "ok" : state === "manual" ? "off" : "warn"}>
            {state === "review"
              ? gt`Under review`
              : state === "active"
                ? gt({ context: "subscription state" })`Active`
                : state === "ending"
                  ? gt({ context: "subscription state" })`Ending`
                  : state === "past-due"
                    ? gt({ context: "subscription state" })`Payment due`
                    : gt({ context: "subscription state, added by hand" })`Manual`}
          </StatusText>

          {state !== "manual" ? (
            <PillButton
              aria-label={gt`Manage subscription for ${{ computer: computer.label }}`}
              onClick={() => {
                appUsage(environmentId).action("subscription_manage_requested");
                openExternal(
                  `${PAC_WEBSITE_URL}/computers/${encodeURIComponent(computer.id.replace(/^server-/, ""))}?vps=billing`,
                );
              }}
            >
              <ExternalLinkIcon />
              <T>Manage</T>
            </PillButton>
          ) : null}
        </>
      }
    />
  );
}

// Invoices are read separately, even while the subscription list is loading or offline.
function BillHistory({ billing }: { readonly billing: PacAccountDetails["billing"] | undefined }) {
  const gt = useGT();
  const environmentId = usePacWorkspaceId();
  const [open, setOpen] = useState(false);
  const openBills = () => {
    appUsage(environmentId).action("billing_history_opened");
    setOpen(true);
  };
  return (
    <>
      {((
        <SettingsLine
          id="bills"
          title={gt`Bill history`}
          description={
            billing?.available !== false
              ? gt`See and download your invoices.`
              : (billing.reason ?? gt`Payments are not set up.`)
          }
          control={
            billing?.available !== false ? (
              <PillButton onClick={openBills}>
                <T>View bills</T>
              </PillButton>
            ) : null
          }
        />
      ))}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogPopup data-pac-task-dialog="" className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{gt`Bills`}</DialogTitle>
            <DialogDescription>{gt`Invoices from the payment provider.`}</DialogDescription>
          </DialogHeader>
          {open ? <BillsList /> : null}
        </DialogPopup>
      </Dialog>
    </>
  );
}

function BillsList() {
  const gt = useGT();
  const locale = useLocale();
  const [bills, setBills] = useState<PacInvoices | null>(null);
  const [error, setError] = useState<unknown>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the invoices from the control plane once the dialog opens.
  useEffect(() => {
    if (error !== null) return;
    let live = true;
    pacBridge()
      ?.getInvoices()
      .then(
        (next) => live && setBills(next),
        (cause: unknown) => live && setError(cause),
      );
    return () => {
      live = false;
    };
  }, [error]);

  return (
    <DialogPanel>
      {bills === null && error === null ? <Spinner size="sm" /> : null}
      {error !== null && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <InlineError error={error} />
          <PillButton onClick={() => setError(null)}>
            <T>Retry</T>
          </PillButton>
        </div>
      )}
      {bills !== null && !bills.available ? (
        <p className="text-sm text-muted-foreground">
          {bills.reason ?? <T>Payments are not set up.</T>}
        </p>
      ) : null}
      {bills?.available && bills.invoices.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          <T>No invoices yet.</T>
        </p>
      ) : null}
      <div className="flex flex-col">
        {(bills?.invoices ?? []).map((invoice) => {
          const link = invoice.pdf ?? invoice.url;
          return (
            <div
              key={invoice.id}
              data-pac-settings-row=""
              className="flex items-center gap-3 border-b border-foreground/6 py-2.5 last:border-b-0"
            >
              <FileTextIcon className="size-4 shrink-0 text-muted-foreground" />
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="text-sm text-foreground">
                  {invoice.createdAt === null ? invoice.id : longDate(invoice.createdAt, locale)}
                </span>
                <span className="text-xs text-muted-foreground">
                  {[
                    invoice.number,
                    formatMoney(invoice.amount, invoice.currency, locale),
                    invoice.balanceCredit !== undefined
                      ? gt`Credit applied ${{ credit: formatMoney(invoice.balanceCredit, invoice.currency, locale) }}`
                      : null,
                    invoice.amountPaid !== undefined && invoice.amountPaid !== invoice.amount
                      ? gt`Paid ${{ paid: formatMoney(invoice.amountPaid, invoice.currency, locale) }}`
                      : null,
                    invoice.dispute === "disputed"
                      ? gt`Payment disputed`
                      : invoice.dispute === "lost"
                        ? gt`Payment reversed after dispute`
                        : invoice.status,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </div>
              {link ? (
                <PillButton tone="ghost" onClick={() => openExternal(link)}>
                  <ExternalLinkIcon />
                  <T>Open</T>
                </PillButton>
              ) : null}
            </div>
          );
        })}
      </div>
    </DialogPanel>
  );
}
