import { ChevronLeftIcon, PanelLeftIcon } from "lucide-react";

export function PhoneBackButton(props: {
  readonly label: string;
  readonly onBack: () => void;
  readonly inline?: boolean;
  readonly library?: boolean;
}) {
  return (
    <button
      type="button"
      data-pac-phone-back={props.inline ? "inline" : ""}
      data-pac-phone-circle={props.inline ? undefined : ""}
      data-phone-drawer-trigger={props.library && !props.inline ? "" : undefined}
      aria-haspopup={props.library ? "dialog" : undefined}
      aria-label={props.label}
      onClick={props.onBack}
      className="flex h-11 items-center gap-0.5 rounded-full pr-3 pl-1 text-lg leading-5.5 font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
    >
      {props.library ? (
        <PanelLeftIcon size={22} aria-hidden />
      ) : (
        <ChevronLeftIcon
          aria-hidden
          size={props.inline ? 28 : 21}

          className="shrink-0"
        />
      )}
      {props.inline && <span className="max-w-24 truncate">{props.label}</span>}
    </button>
  );
}
