import { useGT } from "gt-react";
import { CircleAlertIcon, LoaderCircleIcon } from "lucide-react";
import type { ReactNode } from "react";

import { PacDisclosureLabel } from "./PacDisclosureLabel";

/** One line per activity group. Keep the original action and anchored scroll position. */
export function PhoneActivitySummary(props: {
  label: string;
  active?: boolean;
  failed: boolean;
  expanded: boolean;
  icon: ReactNode;
  elapsed?: ReactNode;
  toggle: () => void;
}) {
  const gt = useGT();
  return (
    <button
      type="button"
      data-pac-phone-activity={props.failed ? "failed" : props.active ? "running" : "settled"}
      className="flex min-h-11 w-full min-w-0 items-center gap-2 rounded-lg text-start text-pac-md leading-5 text-(--pac-touch-quiet) active:bg-muted data-[pac-phone-activity=failed]:text-destructive"
      aria-label={props.failed ? gt`${{ label: props.label }}, tool call failed` : props.label}
      aria-expanded={props.expanded}
      onClick={props.toggle}
    >
      <span className="grid size-4 shrink-0 place-items-center" aria-hidden>
        {props.failed ? (
          <CircleAlertIcon size={16} />
        ) : props.active ? (
          <LoaderCircleIcon
            size={16}
            className="text-(--pac-touch-blue) motion-safe:animate-spin"
          />
        ) : (
          props.icon
        )}
      </span>
      <span className="min-w-0 truncate">
        <PacDisclosureLabel expanded={props.expanded}>{props.label}</PacDisclosureLabel>
      </span>
      {props.elapsed && (
        <span className="ms-auto shrink-0 text-sm tabular-nums">{props.elapsed}</span>
      )}
    </button>
  );
}
