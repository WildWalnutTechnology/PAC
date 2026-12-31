
import { m } from "~/i18n/messages";
import { connectionFailureSummary } from "../connection/connectionSteps.logic";
import type { PacComputer, PacPendingComputer, PacSnapshot } from "@t3tools/pac-bridge";
import { msg, T, useGT, useMessages } from "gt-react";
import { ArrowRightIcon, ArrowUpRightIcon, PlusIcon, RefreshCwIcon } from "lucide-react";
import { type CSSProperties, type ReactNode, useLayoutEffect, useRef, useState } from "react";

import { transitionComputerList } from "../connection/transitionComputerList";
import { ConnectionLog } from "../connection/ConnectionScreen";
import { useNowMinute } from "~/hooks/useNowMinute";
import { Input } from "~/components/ui/input";
import { cn } from "~/lib/utils";

import { requestConnect, usePacConnection } from "../connection/computerActions";
import { GuideFooter } from "../onboarding/GuideFooter";
import { ComputerSetupPage } from "../onboarding/ComputerSetupPage";
import {
  PacBackdrop,
  PacPillButton,
  PickerGlitchField,
  usePacKeys,
} from "../onboarding/PacBackdrop";
import {
  moveSelection,
  pacComputerListStatus,
  type PacComputerListStatus,
} from "./chooseComputer.logic";
import { pacBridge, usePacSnapshot } from "./pacAccountStore";
import { PacSignInTexture, PacSignInVisual } from "./PacSignInVisual";
import { type SignInErrorKind, signInErrorKind } from "./signInError.logic";
import { SetupAccountDetails } from "./SetupAccountDetails";
import { refreshAccountDetails } from "./useAccountDetails";

import "./pacSignIn.css";
import { usePaperTouch } from "../shell/pacPhone";
import { LIST_STATUS, orderPath, useOrderMessages } from "./computerLabels";

import { PAC_WEBSITE_URL } from "../website";

export { PAC_WEBSITE_URL };

const openWebsite = (path: string) =>
  void window.desktopBridge?.openExternal(`${PAC_WEBSITE_URL}${path}`);

const PRODUCT_NAME = "personal agent computer";

export function hasCloudConnectionScreen(computerId: string | null) {
  return !!computerId?.startsWith("server-") && !!pacBridge()?.getComputerStatus;
}

/** The first screens of the PAC App: sign in with the browser, then choose a cloud computer. */
export function PacFirstRun(props: {
  readonly returning?: boolean;
  readonly connecting?: boolean;
  readonly activeComputerId?: string | null;
  readonly setup?: ReactNode;
  readonly onConnect?: (computer: PacComputer) => void;
  readonly onExitGuide?: () => void;
}) {
  const gt = useGT();
  const snapshot = usePacSnapshot();
  const touch = usePaperTouch();

  if (snapshot === null)
    return (
      <PacBackdrop variant="boot" className="items-center justify-center px-6">
        <ConnectionLog detail={gt`Reading the account and the saved computers`} showCurrent />
      </PacBackdrop>
    );
  if (snapshot.account.status !== "signed-in") return <SignIn snapshot={snapshot} />;


  return (
    <ChooseComputer
      snapshot={snapshot}
      {...props}
      returning={props.returning ?? snapshot.account.user?.onboardingDone ?? false}
      onConnect={props.onConnect ?? requestConnect}
      onRefresh={() => void pacBridge()?.refreshComputers()}
      onSignOut={() => void pacBridge()?.signOut()}
    />
  );
}

/** Failures of signing in that the screen explains itself; anything else shows as it came. */
const SIGN_IN_ERROR = {
  browser: msg("The browser did not open. Copy the link below and open it in a browser yourself."),
  stale: msg(
    "The browser finished a sign-in this window was no longer waiting for. Sign in again from here.",
  ),
  expired: msg(
    "That sign-in took too long or was already used. Sign in again, and return here within two minutes.",
  ),
  code: msg(
    "That code is wrong or has expired. Check the browser page, or open the browser again for a new code.",
  ),
  unreachable: msg("PAC could not be reached. Check the network, then sign in again."),
  intercepted: msg(
    "Something on this network answered in place of PAC. Try another network, or turn off the proxy or VPN.",
  ),
  session: msg("You were signed out. Sign in again to continue."),
} as const satisfies Record<Exclude<SignInErrorKind, "other">, string>;

function SignIn({ snapshot }: { readonly snapshot: PacSnapshot }) {
  const touch = usePaperTouch();
  const m = useMessages();
  const bridge = pacBridge();
  // Hosts that know the failure say which one; older ones only send the text.
  const errorKind = snapshot.account.error
    ? (snapshot.account.errorKind ?? signInErrorKind(snapshot.account.error))
    : null;
  const waiting = snapshot.account.status === "signing-in";
  const signIn = () => {
    {
      void bridge?.signIn();
    }
  };
  usePacKeys([{ key: "Enter", run: signIn, disabled: waiting }]);

  return (
    <PacBackdrop variant="sign-in" className="overflow-y-auto">
      <PacSignInVisual
        status={snapshot.account.status}
        field={<PickerGlitchField mode="scrolling" />}
      />
      <div
        data-pac-sign-in-content=""
        className="relative grid flex-1 justify-items-center px-6 text-center"
      >
        <h1 className="flex max-w-lg flex-col items-center gap-3">
          <span className="text-xs font-medium tracking-widest sm:text-sm">
            {(<T>Login to your first</T>)}
          </span>{" "}
          <span className="text-2xl leading-tight font-light tracking-wide text-balance sm:text-3xl lg:text-4xl">
            {PRODUCT_NAME}
          </span>
        </h1>
        <div data-pac-sign-in-action="" className="flex flex-col items-center gap-3">
          <div data-pac-sign-in-button-light="">
            <PacSignInTexture status={snapshot.account.status} />
            <PacPillButton
              variant="primary"
              className="h-13 min-w-46 px-7.5 text-pac-md"
              onClick={signIn}
            >
              {waiting ? <T>Open the browser again</T> : <T>Sign in with browser</T>}
            </PacPillButton>
          </div>
          {snapshot.account.error ? (
            <p role="alert" className="max-w-md text-sm text-pac-bad-text">
              {errorKind && errorKind !== "other"
                ? m(SIGN_IN_ERROR[errorKind])
                : snapshot.account.error}
            </p>
          ) : null}
          {waiting ? (
            <SignInWaitingActions
              browserOpened={snapshot.account.error === null}
              copyLink={bridge?.copySignInLink}
              submitCode={bridge?.submitSignInCode}
              onCancel={() => void bridge?.signOut()}
            />
          ) : null}
        </div>
      </div>
    </PacBackdrop>
  );
}

function SignInWaitingActions(props: {
  readonly browserOpened: boolean;
  readonly copyLink: (() => Promise<void>) | undefined;
  readonly submitCode: ((code: string) => Promise<void>) | undefined;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">("idle");
  const buttonClass =
    "min-h-8 rounded-md px-3 outline-none hover:text-pac-fg hover:underline focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-pac-focus";

  return (
    <div className="flex max-w-md flex-col items-center gap-1 text-sm text-pac-muted">
      {props.browserOpened ? (
        <p role="status">
          <T>
            Opened in your browser. Sign in there and allow the page to open PAC; this window then
            continues by itself.
          </T>
        </p>
      ) : null}
      <div className="flex flex-wrap justify-center">
        {props.copyLink ? (
          <button
            type="button"
            className={buttonClass}
            onClick={() =>
              void props.copyLink?.().then(
                () => setCopyStatus("copied"),
                () => setCopyStatus("failed"),
              )
            }
          >
            <span aria-live="polite">
              {copyStatus === "copied" ? <T>Copied</T> : <T>Copy browser link</T>}
            </span>
          </button>
        ) : null}
        <button type="button" className={buttonClass} onClick={props.onCancel}>
          {(<T>Cancel</T>)}
        </button>
      </div>
      {copyStatus === "failed" ? (
        <p role="alert" className="text-pac-bad-text">
          {gt`Could not copy`}
        </p>
      ) : null}
      {props.submitCode ? <SignInCodeForm submit={props.submitCode} /> : null}
    </div>
  );
}

/** The way back in when the browser cannot open the App: its page also shows a short code. */
function SignInCodeForm(props: { readonly submit: (code: string) => Promise<void> }) {
  const gt = useGT();
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const code = value.replace(/\D/gu, "");
  const ready = code.length === 8 && !busy;
  return (
    <form
      className="mt-3 flex flex-col items-center gap-2.5"
      onSubmit={(event) => {
        event.preventDefault();
        if (!ready) return;
        setBusy(true);
        void props
          .submit(code)
          .catch(() => undefined)
          .finally(() => setBusy(false));
      }}
    >
      <label htmlFor="pac-sign-in-code">
        <T>Browser did not bring you back? Enter the code shown on its page.</T>
      </label>
      <div className="flex items-center gap-2">
        <Input
          id="pac-sign-in-code"
          nativeInput
          font="mono"
          className="w-36"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder={gt`8-digit code`}
          inputMode="numeric"
          autoComplete="one-time-code"
          spellCheck={false}
          disabled={busy}
        />
        <PacPillButton
          variant="outline"
          type="submit"
          className="h-8.5 px-4 sm:h-7.5"
          disabled={!ready}
        >
          <T>Sign in</T>
        </PacPillButton>
      </div>
    </form>
  );
}

function attemptDetail(
  attempt: import("../connection/computerActions").ComputerAttempt | undefined,
) {
  if (attempt?.status === "connecting")
    return attempt.stage === "retrying"
      ? m(msg("Connection interrupted. Retrying…"))
      : attempt.stage;
  if (attempt?.status === "failed") return attempt.error;
  return attempt?.status;
}

const PENDING_TONE = {
  invoice: "bg-pac-warn",
  backup: "bg-pac-warn",
  backing_up: "bg-pac-running-blue",
  restoring: "bg-pac-running-blue",
  payment: "bg-pac-warn",
  processing: "bg-pac-running-blue",
  setup: "bg-pac-running-blue",
  review: "bg-pac-warn",
} as const satisfies Record<PacPendingComputer["state"], string>;

const LIST_STATUS_TONE = {
  connecting: "bg-pac-running-blue",
  gateway: "bg-pac-warn",
  failed: "bg-pac-bad",
  online: "bg-pac-ok",
  asleep: "bg-pac-dim",
  unknown: "bg-pac-dim",
} as const satisfies Record<PacComputerListStatus, string>;

function PendingOrders({
  pending,
  guideWidth,
  pickerWidth,
}: {
  readonly pending: readonly PacPendingComputer[];
  readonly guideWidth?: string | undefined;
  readonly pickerWidth?: string | undefined;
}) {
  const gt = useGT();
  const messages = useOrderMessages(pending);
  return (
    <>
      <ul
        aria-label={gt`Orders in progress`}
        data-pac-guide-width={guideWidth}
        className={cn(
          "grid w-full gap-3 py-2",
          pickerWidth,
          pending.length > 1 && "min-[1440px]:grid-cols-2",
        )}
      >
        {pending.map((order) => {
          const { status, detail } = messages(order);
          return (
            <li key={order.id} className="contents">
              <button
                type="button"
                data-pac-picker-card=""
                data-pac-picker-pending={order.state}
                onClick={() => openWebsite(orderPath(order))}
              >
                <span aria-hidden data-pac-picker-machine="">
                  <span />
                </span>
                <span className="flex min-w-0 flex-col items-start gap-1">
                  <span data-pac-picker-status="">
                    <span
                      aria-hidden
                      className={cn("size-2 shrink-0 rounded-full", PENDING_TONE[order.state])}
                    />
                    {status}
                  </span>
                  <span className="line-clamp-2 text-base leading-6 font-semibold wrap-anywhere">
                    {order.label || gt`New computer`}
                  </span>
                  <span className="text-xs leading-4 text-pac-muted">{detail}</span>
                </span>
                <span data-pac-picker-arrow="" aria-label={gt`Open on the website`}>
                  <ArrowUpRightIcon size={16} aria-hidden />
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {pending.some((order) => order.state === "review") && (
        <PacPillButton
          variant="outline"
          onClick={() => openWebsite("/support")}
        >{gt`Contact support`}</PacPillButton>
      )}
    </>
  );
}

function ChooseComputer({
  snapshot,
  activeComputerId,
  connecting,
  returning,
  setup,
  onConnect,
  onRefresh,
  onSignOut,
  onExitGuide,
}: {
  readonly snapshot: Pick<
    PacSnapshot,
    "account" | "computers" | "pendingComputers" | "computersLoaded" | "computersError"
  >;
  readonly returning?: boolean;
  readonly connecting?: boolean;
  readonly activeComputerId?: string | null;
  readonly setup?: ReactNode;
  readonly onConnect: (computer: PacComputer) => void;
  readonly onRefresh: () => void;
  readonly onSignOut: () => void;
  readonly onExitGuide?: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const attempts = usePacConnection((state) => state.attempts);
  const [initialArrival, setInitialArrival] = useState(() => {
    const [navigation] = performance.getEntriesByType(
      "navigation",
    ) as PerformanceNavigationTiming[];
    return navigation?.type !== "reload";
  });
  const refresh = () => {
    setInitialArrival(false);
    refreshAccountDetails();
    onRefresh();
  };
  const [selected, setSelected] = useState(0);
  // Ticks, so a computer that comes online or goes quiet changes its status while the list is open.
  const nowMs = Date.parse(`${useNowMinute()}Z`);
  const computers = snapshot.computers;
  const pending = snapshot.pendingComputers ?? [];
  const count = new Set([...computers, ...pending].map((item) => item.id)).size;
  const emptyPicker =
    setup == null &&
    computers.length === 0 &&
    pending.length === 0 &&
    snapshot.computersLoaded &&
    !snapshot.computersError;
  const focused = computers.find((computer) => computer.id === activeComputerId);
  const listRef = useRef<HTMLDivElement>(null);
  const scrollBeforeChoice = useRef(0);
  // Restore the list position before the browser captures the return transition.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sets the scroll position of the list's scroll-area viewport, a DOM node
  useLayoutEffect(() => {
    const viewport = listRef.current?.closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
    if (viewport) viewport.scrollTop = activeComputerId ? 0 : scrollBeforeChoice.current;
  }, [activeComputerId]);
  const visibleComputers = focused ? [focused] : computers;
  const current = focused ?? computers[Math.min(selected, computers.length - 1)];
  const busy = (computer: PacComputer) => {
    const status = attempts[computer.id]?.status;
    return status === "connecting" || status === "waiting-for-gateway";
  };
  const enter = (computer: PacComputer | undefined) => {
    if (!computer || computer.id === activeComputerId) return;
    // A scoped view transition requires the list to survive the change.
    if (hasCloudConnectionScreen(computer.id)) {
      onConnect(computer);
      return;
    }
    scrollBeforeChoice.current =
      listRef.current?.closest('[data-slot="scroll-area-viewport"]')?.scrollTop ?? 0;
    transitionComputerList(() => {
      setInitialArrival(false);
      onConnect(computer);
    });
  };
  const getComputer = () => openWebsite("/computers/new");
  usePacKeys([
    {
      key: "ArrowDown",
      disabled: setup != null || Boolean(focused),
      run: () => setSelected((index) => moveSelection(index, 1, computers.length)),
    },
    {
      key: "ArrowUp",
      disabled: setup != null || Boolean(focused),
      run: () => setSelected((index) => moveSelection(index, -1, computers.length)),
    },
    { key: "Enter", run: () => enter(current), disabled: current === undefined || setup != null },
    { key: "b", run: getComputer, disabled: setup != null || Boolean(focused) },
    { key: "r", run: refresh, disabled: setup != null || Boolean(focused) },
  ]);
  const connectionDetail = current && attemptDetail(attempts[current.id]);
  const pickerLog =
    setup == null && [snapshot.computersError, connectionDetail].filter(Boolean).join("\n");
  const pickerError =
    snapshot.computersError ||
    (setup == null && current && attempts[current.id]?.status === "failed"
      ? connectionDetail
      : null);
  const narrow = returning && computers.length <= 1;
  const pickerWidth = narrow ? "max-w-[45.5rem]" : undefined;
  const guideWidth = narrow ? undefined : "";

  return (
    <ComputerSetupPage
      connecting={Boolean(focused && connecting)}
      returning={returning ?? false}
      accountName={snapshot.account.user?.name ?? null}
      toolbar={
        <div className="px-6">
          <div
            data-pac-picker-toolbar=""
            data-pac-guide-width={guideWidth}
            className={cn("mx-auto", pickerWidth)}
          >
            <div className="flex shrink-0 items-center gap-2 text-sm font-semibold">
              {returning ? (
                <h1 className="text-2xl tracking-tight">{gt`Computers`}</h1>
              ) : (
                gt`Computers`
              )}
              <span className="font-pac-mono text-xs font-normal text-pac-muted">{count}</span>
            </div>
            <div data-pac-picker-actions="">
              {pickerLog && <ConnectionLog key={current?.id} detail={pickerLog} compact />}

              {!emptyPicker && (
                <button
                  type="button"
                  data-pac-picker-action=""
                  aria-label={gt`Check orders`}
                  onClick={() => openWebsite("/computers")}
                >
                  <ArrowUpRightIcon aria-hidden size={16} />
                  <span className="max-sm:sr-only">{gt`Check orders`}</span>
                </button>
              )}
              {computers.length > 0 ? (
                <button type="button" data-pac-picker-action="" onClick={getComputer}>
                  <PlusIcon aria-hidden size={16} />
                  <span className="max-sm:sr-only">
                    <T>Buy a computer</T>
                  </span>
                </button>
              ) : null}
              <button type="button" data-pac-picker-action="" onClick={refresh}>
                <RefreshCwIcon aria-hidden size={16} />
                <span className="max-sm:sr-only">{gt`Refresh`}</span>
              </button>
            </div>
          </div>
        </div>
      }
      footer={
        returning || (computers.length === 0 && !onExitGuide) ? (
          <SetupAccountDetails account={snapshot.account.user} onSignOut={onSignOut} />
        ) : (
          <GuideFooter step={1} back={null}>
            {onExitGuide && (
              <PacPillButton variant="outline" onClick={onExitGuide}>
                <T>Back to the workspace</T>
              </PacPillButton>
            )}
            <PacPillButton
              variant="primary"
              disabled={!current || setup != null || current.id === activeComputerId}
              onClick={() => enter(current)}
            >
              {gt`Next step`}
            </PacPillButton>
          </GuideFooter>
        )
      }
    >
      {computers.length > 0 ? (
        <div
          ref={listRef}
          data-initial-arrival={(!returning && !focused && initialArrival) || undefined}
          role="listbox"
          aria-label={gt`Computers`}
          data-pac-guide-width={guideWidth}
          className={cn(
            "grid w-full gap-3 py-2",
            pickerWidth,
            visibleComputers.length > 1 && "min-[1440px]:grid-cols-2",
          )}
        >
          {visibleComputers.map((computer, index) => {
            const connectingHere = connecting && computer.id === activeComputerId;
            const status = connectingHere
              ? "connecting"
              : pacComputerListStatus(computer, attempts[computer.id], nowMs);
            const active = activeComputerId
              ? computer.id === activeComputerId
              : computer === current;
            return (
              <button
                key={computer.id}
                type="button"
                role="option"
                aria-selected={active}
                disabled={computer.id === activeComputerId}
                onFocus={() => setSelected(index)}
                onMouseEnter={() => setSelected(index)}
                onClick={() => enter(computer)}
                data-connecting={connectingHere || undefined}
                data-pac-picker-card=""
                style={
                  {
                    "--pac-card-transition": CSS.escape("pac-computer-" + computer.id),
                    "--card-delay": `${Math.min(index, 7) * 48}ms`,
                  } as CSSProperties
                }
              >
                <span aria-hidden data-pac-picker-machine="">
                  <span />
                </span>
                <span className="flex min-w-0 flex-col items-start gap-1">
                  <span data-pac-picker-status="">
                    <span
                      aria-hidden
                      className={cn("size-2 shrink-0 rounded-full", LIST_STATUS_TONE[status])}
                    />
                    {m(LIST_STATUS[status])}
                  </span>
                  <span className="line-clamp-2 text-base leading-6 font-semibold wrap-anywhere">
                    {computer.label}
                  </span>
                  <span className="text-xs leading-4 text-pac-muted">
                    {computer.connectionState !== "ready"
                      ? computer.connectionApplied === null
                        ? gt`Finishing setup…`
                        : gt`Switching…`
                      : computer.connectionMode === "gateway"
                        ? gt`PAC Channel`
                        : gt`Auto`}
                  </span>
                </span>
                {!busy(computer) && computer.id !== activeComputerId ? (
                  <span data-pac-picker-arrow="" aria-hidden>
                    <ArrowRightIcon size={16} />
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      ) : null}
      {setup == null && !focused && pending.length > 0 ? (
        <PendingOrders pending={pending} guideWidth={guideWidth} pickerWidth={pickerWidth} />
      ) : null}
      {!snapshot.computersLoaded && !snapshot.computersError ? (
        <p role="status" className="mt-4 text-sm text-pac-muted">
          {gt`Loading your computers…`}
        </p>
      ) : null}
      {pickerError && (
        <p
          role="status"
          data-pac-guide-width={guideWidth}
          className={cn("mt-4 w-full truncate text-center text-sm text-pac-muted", pickerWidth)}
        >
          {connectionFailureSummary(pickerError)}
        </p>
      )}
      {setup != null ? (
        <div
          data-pac-connection-detail=""
          data-pac-guide-width={guideWidth}
          className={cn("mt-6 w-full text-left has-[>[data-pac-gate]]:mt-2", pickerWidth)}
        >
          {setup}
        </div>
      ) : emptyPicker ? (
        <div className="mt-6 flex max-w-md flex-col items-center gap-3 text-center">
          {((
            <p className="text-sm text-pac-muted">
              <T>
                This account has no computers yet. One you just bought shows up here by itself, even
                while it is still being set up.
              </T>{" "}
              {gt`Already paid? Check your orders and use the same account and sign-in method you used to buy the computer.`}
            </p>
          ))}
          <div className="flex flex-wrap justify-center gap-3">
            <PacPillButton variant="primary" onClick={() => openWebsite("/computers")}>
              {gt`Check orders`}
              <ArrowUpRightIcon size={16} aria-hidden />
            </PacPillButton>
            <PacPillButton variant="outline" onClick={getComputer}>
              <PlusIcon size={16} aria-hidden />
              <T>Buy a computer</T>
            </PacPillButton>
          </div>
        </div>
      ) : null}
    </ComputerSetupPage>
  );
}
