import { useGT } from "gt-react";
import { FileKey2Icon, GlobeIcon, SquareArrowOutUpRightIcon, WifiOffIcon } from "lucide-react";
import { useState } from "react";
import { recoveryLogText } from "../connection/recoveryLogText";
import { PAC_WEBSITE_URL } from "../website";
import { PhoneEntryHeader, PhoneMark } from "./PhoneGate";
import { PhoneSignInGlow } from "./PhoneSignInGlow";
import { pacBridge } from "./pacAccountStore";
import type { SignInErrorKind } from "./signInError.logic";

export function PhoneSignIn(props: {
  readonly waiting: boolean;
  readonly errorKind: SignInErrorKind | null;
  readonly error: string | null;
}) {
  const gt = useGT();
  const bridge = pacBridge();
  const [copy, setCopy] = useState<"idle" | "ok" | "failed">("idle");
  const [failed, setFailed] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const error = failed ? gt`Please check your internet connection and try again.` : props.error;
  const signIn = () => {
    setDismissed(false);
    setCopy("idle");
    setFailed(false);
    void bridge?.signIn().catch(() => setFailed(true));
  };
  const session = props.errorKind === "session";
  const browser = props.waiting && !!error;
  const network = !props.waiting && !!error && !session;
  const continuing = props.waiting || !!error;
  const Icon = session
    ? FileKey2Icon
    : browser
      ? SquareArrowOutUpRightIcon
      : network
        ? WifiOffIcon
        : GlobeIcon;
  const title = session
    ? gt`Please sign in again`
    : browser
      ? gt`The browser did not open`
      : network
        ? gt`Unable to connect`
        : gt`Waiting for browser authorization`;
  const back = () => {
    if (props.waiting) void bridge?.signOut();
    else {
      setFailed(false);
      setDismissed(true);
    }
  };
  if (!continuing || (dismissed && !props.waiting && !failed)) {
    return (
      <main data-pac-phone-entry="sign-in">
        <div data-pac-entry-content="">
          <div data-pac-entry-brand="">
            <h1>
              <span>{gt`Connect to your`}</span>
              <strong>{gt`Agent Computer`}</strong>
            </h1>
            <div data-pac-entry-sky="">
              <PhoneMark signIn />
            </div>
          </div>
          <PhoneSignInGlow />
          <div data-pac-entry-card="login">
            <button type="button" data-pac-entry-primary="" onClick={signIn}>
              {gt({ context: "Phone sign-in button" })`Sign in with browser`}
            </button>
            <button
              type="button"
              data-pac-entry-link=""
              onClick={() => void window.desktopBridge?.openExternal(PAC_WEBSITE_URL + "/guide")}
            >
              {gt`Trouble signing in?`}
            </button>
          </div>
        </div>
      </main>
    );
  }
  return (
    <main data-pac-phone-entry="authorization">
      <div data-pac-entry-content="">
        <PhoneEntryHeader onBack={back} />
        <PhoneMark signIn />
        <div data-pac-entry-card="authorization">
          <div data-pac-entry-symbol={session ? "session" : error ? "warning" : "waiting"}>
            <Icon size={40} strokeWidth={1.8} aria-hidden />
          </div>
          <h1 role={error ? "alert" : "status"}>{title}</h1>
          <p>
            {browser
              ? gt`Reopen the browser or copy the link to continue in Safari.`
              : session
                ? gt`Your session expired. Sign in again to continue.`
                : network && props.errorKind === "unreachable"
                  ? gt`Check your internet connection, then try again.`
                  : error
                    ? recoveryLogText(error)
                    : gt`Sign in using your browser. PAC will continue automatically.`}
          </p>
          <button type="button" data-pac-entry-primary="" onClick={signIn}>
            {props.waiting
              ? gt`Open the browser again`
              : session
                ? gt`Sign in again`
                : gt`Try again`}
          </button>
          {props.waiting && bridge?.copySignInLink ? (
            <button
              type="button"
              data-pac-entry-link=""
              onClick={() =>
                void bridge.copySignInLink?.().then(
                  () => setCopy("ok"),
                  () => setCopy("failed"),
                )
              }
            >
              <span aria-live="polite">
                {copy === "ok"
                  ? gt`Copied`
                  : copy === "failed"
                    ? gt`Could not copy`
                    : gt`Copy sign-in link`}
              </span>
            </button>
          ) : network && props.errorKind === "unreachable" && error ? (
            <details className="mt-3 text-sm">
              <summary className="cursor-pointer py-3 text-base text-pac-focus">{gt`View diagnostics`}</summary>
              {recoveryLogText(error)}
            </details>
          ) : (
            <button
              type="button"
              data-pac-entry-link=""
              onClick={() =>
                void window.desktopBridge?.openExternal(
                  PAC_WEBSITE_URL + (session ? "/computers" : "/guide"),
                )
              }
            >
              {session ? gt`My cloud computers` : gt`Trouble signing in?`}
            </button>
          )}
        </div>
      </div>
    </main>
  );
}
