import { useGT } from "gt-react";
import { ChevronLeftIcon, CloudIcon } from "lucide-react";
import type { ReactNode } from "react";
import { PAC_LOGO_PATHS } from "../shell/logoMask";
import "./phoneGate.css";

/** The account and connection gates run before PacShell sets the touch attributes. */
export function isPhoneGate() {
  return typeof window !== "undefined" && window.__pacFormFactor === "phone";
}

export function PhoneMark({ signIn = false }: { readonly signIn?: boolean }) {
  return (
    <svg
      aria-hidden
      data-pac-phone-mark=""
      data-pac-sign-in-mark={signIn ? "" : undefined}
      viewBox="0 0 1180 520"
      fill="none"
      stroke="currentColor"
      strokeWidth={70}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {PAC_LOGO_PATHS.map((path) => (
        <path key={path} d={path} />
      ))}
    </svg>
  );
}

export function PhoneBoot() {
  const gt = useGT();
  return (
    <div data-pac-phone-entry="boot" role="status" aria-label={gt`Loading…`}>
      <PhoneMark />
      <span aria-hidden data-pac-phone-boot-ring="" />
    </div>
  );
}

export function PhoneCloudIcon() {
  return (
    <span aria-hidden data-pac-phone-cloud="">
      <CloudIcon size="66%" strokeWidth={1.7} />
    </span>
  );
}

export function PhoneEntryHeader(props: {
  readonly onBack: () => void;
  readonly title?: ReactNode;
  readonly action?: ReactNode;
}) {
  const gt = useGT();
  return (
    <header data-pac-entry-header="">
      <button type="button" aria-label={gt`Back`} data-pac-entry-circle="" onClick={props.onBack}>
        <ChevronLeftIcon size={22} aria-hidden />
      </button>
      <div className="min-w-0 text-center">{props.title}</div>
      {props.action}
    </header>
  );
}
