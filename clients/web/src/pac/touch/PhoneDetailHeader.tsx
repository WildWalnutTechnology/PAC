import { useGT } from "gt-react";
import { ChevronLeftIcon } from "lucide-react";
import type { ReactNode } from "react";

/** Keep the title centered even when there's no trailing action. */
export function PhoneDetailHeader(props: {
  title: string;
  subtitle?: string;
  back: () => void;
  action?: ReactNode;
}) {
  const gt = useGT();
  return (
    <header
      data-pac-phone-detail-header=""
      className="grid h-13 shrink-0 grid-cols-[44px_minmax(0,1fr)_44px] items-center gap-3 px-4.5 text-(--pac-touch-ink)"
    >
      <button type="button" data-pac-phone-circle="" aria-label={gt`Back`} onClick={props.back}>
        <ChevronLeftIcon size={21} strokeWidth={2.2} />
      </button>
      {props.subtitle ? (
        <div className="min-w-0 text-center">
          <h1 data-work-body="" className="truncate font-semibold">
            {props.title}
          </h1>
          <p data-work-time="" className="truncate text-muted-foreground">
            {props.subtitle}
          </p>
        </div>
      ) : (
        <h1 className="truncate text-center leading-6 font-semibold">{props.title}</h1>
      )}
      {props.action}
    </header>
  );
}
