
import { useGT } from "gt-react";
import type { ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { DialogPopup, DialogTitle } from "~/components/ui/dialog";

export function BotFormPopup(props: {
  readonly title: string;
  readonly sidebar: ReactNode;
  readonly children: ReactNode;
  readonly error: string | null;
  readonly busy: boolean;
  readonly ready: boolean;
  readonly submitLabel: string;
  readonly onSubmit: () => void;
  readonly onCancel: () => void;
  readonly hint?: ReactNode;
}) {
  const gt = useGT();
  return (
    <DialogPopup
      data-pac-task-dialog=""
      showCloseButton={true}
      variant="solid"
      className="overflow-hidden sm:max-w-[680px] [&>button]:end-4 [&>button]:top-4 [&>button]:z-20"
    >
      <form
        aria-busy={props.busy}
        className="grid min-h-0 overflow-y-auto overscroll-contain sm:grid-cols-[248px_minmax(0,1fr)]"
        onSubmit={(event) => {
          event.preventDefault();
          if (props.ready && !props.busy) props.onSubmit();
        }}
      >
        <div className="flex min-w-0 flex-col gap-4 bg-muted/50 p-5 sm:border-e sm:p-6 [&_[data-slot=select-trigger]]:min-w-0">
          <DialogTitle className="max-sm:me-8">{props.title}</DialogTitle>
          {props.sidebar}
        </div>
        <div className="flex min-w-0 flex-col px-5 pt-5 sm:px-6 sm:pt-6">
          {props.children}
          <div className="sticky bottom-0 z-10 mt-auto flex flex-wrap items-center gap-2 bg-popover py-5 wrap-anywhere sm:pb-6">
            {props.error ? (
              <p role="alert" className="w-full text-sm text-destructive">
                {props.error}
              </p>
            ) : (
              props.hint
            )}
            <div
              data-phone-dialog-actions=""
              className="ms-auto flex gap-2 [&_button]:h-9 [&_button]:px-4"
            >
              <Button
                type="button"
                variant="outline"
                disabled={props.busy}
                onClick={props.onCancel}
              >
                {(gt`Cancel`)}
              </Button>
              <Button type="submit" disabled={props.busy || !props.ready}>
                {props.submitLabel}
              </Button>
            </div>
          </div>
        </div>
      </form>
    </DialogPopup>
  );
}
