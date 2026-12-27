import { T } from "gt-react";
import { ArrowUpRightIcon, ScrollTextIcon } from "lucide-react";
import { type ReactNode, use, useId } from "react";

import { PhoneEntryHeader } from "../account/PhoneGate";
import { PhoneConnectionContext } from "./phoneConnectionContext";
import { pacPillStyles } from "../onboarding/pacPillStyles";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "~/components/ui/dialog";
import { ScrollArea } from "~/components/ui/scroll-area";

export function ConnectionLogDialog(props: {
  readonly children: ReactNode;
  readonly description?: ReactNode;
  /** A bar for a connection still being set up, kept above the lines as they scroll. */
  readonly progress?: ReactNode;
  readonly compact?: boolean;
  readonly recovery?: boolean;
  readonly shortcut?: boolean;
  readonly toolbar?: ReactNode;
  readonly onViewportScroll?: (viewport: HTMLElement) => void;
  readonly onClose?: () => void;
}) {
  const labelId = useId();
  const phone = use(PhoneConnectionContext);
  if (phone) {
    return (
      <Dialog
        open={phone.logOpen}
        onOpenChange={(open) => {
          phone.setLogOpen(open);
          if (!open) props.onClose?.();
        }}
      >
        <DialogTrigger data-phone-log-trigger="">
          <ScrollTextIcon size={18} aria-hidden />
          <T>Connection log</T>
        </DialogTrigger>
        <DialogPopup variant="fullscreen" showCloseButton={false} data-pac-phone-entry="log">
          <div data-pac-entry-content="">
            <PhoneEntryHeader
              onBack={() => {
                phone.setLogOpen(false);
                props.onClose?.();
              }}
              title={
                <>
                  <DialogTitle id={labelId}>
                    <T>Connection log</T>
                  </DialogTitle>
                  <p className="truncate">{phone.name}</p>
                </>
              }
            />
            {props.description && <DialogDescription>{props.description}</DialogDescription>}
            {props.progress}
            <div
              role="region"
              aria-labelledby={labelId}
              tabIndex={0}
              data-phone-log-content=""
              onScroll={(event) => props.onViewportScroll?.(event.currentTarget)}
            >
              {props.children}
            </div>
            {props.toolbar && <div data-phone-log-tools="">{props.toolbar}</div>}
          </div>
        </DialogPopup>
      </Dialog>
    );
  }
  return (
    <Dialog onOpenChange={(open) => !open && props.onClose?.()}>
      <DialogTrigger
        render={
          props.compact ? (
            <button type="button" data-pac-picker-action="" />
          ) : props.shortcut ? (
            <button
              type="button"
              className="inline-flex min-h-12 min-w-[min(138px,40vw)] items-center justify-center gap-2 rounded-full bg-pac-fg/[.04] px-4 py-2 text-sm font-medium text-pac-fg hover:bg-pac-fg/[.08] focus-visible:ring-2 focus-visible:ring-pac-focus focus-visible:ring-inset dark:bg-pac-card dark:hover:bg-pac-fg/10"
            />
          ) : props.recovery ? (
            // A support tool, not a next step: quiet, under the actions.
            <Button size="xs-multiline" variant="ghost-muted" />
          ) : (
            <button type="button" className={pacPillStyles("outline")} />
          )
        }
      >
        {(props.compact || props.shortcut) && <ScrollTextIcon aria-hidden size={16} />}
        <span className={props.compact ? "max-sm:sr-only" : undefined}>
          <T>Connection log</T>
        </span>
        {props.recovery && props.toolbar && !props.shortcut && <ArrowUpRightIcon aria-hidden />}
      </DialogTrigger>
      <DialogPopup
        data-pac-task-dialog=""
        variant={props.recovery ? "solid" : "default"}
        bottomStickOnMobile={false}
        className={props.toolbar ? "sm:max-w-[42rem]" : "sm:max-w-[32rem]"}
      >
        <DialogHeader>
          <DialogTitle id={labelId}>
            <T>Connection log</T>
          </DialogTitle>
          {props.description ? <DialogDescription>{props.description}</DialogDescription> : null}
        </DialogHeader>
        {props.progress ? <div className="px-6 pb-4">{props.progress}</div> : null}
        {props.toolbar ? <div className="px-6 pb-3">{props.toolbar}</div> : null}
        <div
          role="region"
          aria-labelledby={labelId}
          className={props.toolbar ? "h-[min(32rem,55dvh)] min-h-0" : "h-[min(23rem,55dvh)]"}
          onScrollCapture={(event) => {
            if (event.target instanceof HTMLElement) props.onViewportScroll?.(event.target);
          }}
        >
          <ScrollArea scrollFade observeContent viewportTabIndex={0}>
            <div className="px-6 pb-3">{props.children}</div>
          </ScrollArea>
        </div>
      </DialogPopup>
    </Dialog>
  );
}
