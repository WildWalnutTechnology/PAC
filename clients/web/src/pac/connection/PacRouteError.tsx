
import { T, useGT, useLocale } from "gt-react";
import { useEffect, useState, type ReactNode } from "react";

import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "~/components/ui/dialog";
import { Button } from "~/components/ui/button";
import { ScrollArea } from "~/components/ui/scroll-area";
import { finishPacBoot } from "../onboarding/pacBootHandoff";

import { returnToPhoneComputers } from "./computerActions";


import { RecoveryScreen } from "./RecoveryScreen";

export function PacRouteError({
  message,
  time,
  report,
  retry,
  copy,
}: {
  readonly message: string;
  readonly time: Date;
  readonly report: string;
  readonly retry: () => void;
  readonly copy: ReactNode;
}) {
  const locale = useLocale();
  const gt = useGT();
  const [reportOpen, setReportOpen] = useState(false);
  const phone = false;
  const back = () => {
    returnToPhoneComputers();
    // The route boundary replaced PacGate. Remount it after forgetting the failed workspace.
    retry();
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- release the HTML splash when the root error boundary replaces the startup gates.
  useEffect(finishPacBoot, []);

  return (
    <div className="flex h-dvh min-h-0 flex-col" data-phone-route-error={(undefined)}>

      <RecoveryScreen>
        <div className="grid min-w-0 gap-2">
          <h1 className="text-2xl font-semibold">
            <T>The page could not be loaded.</T>
          </h1>
          <p className="line-clamp-2 text-sm wrap-anywhere text-muted-foreground">
            {message} · {time.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })}
          </p>
        </div>
        <div className="flex flex-wrap justify-center gap-2">
          <Button size="lg" onClick={retry}>
            <T>Try again</T>
          </Button>
          <Dialog {...(({}))}>
            <DialogTrigger render={<Button size="lg" variant="outline" />}>
              <T>Show details</T>
            </DialogTrigger>
            <DialogPopup
              variant="solid"
              showCloseButton={!phone}
              bottomStickOnMobile={false}
              data-pac-task-dialog={(undefined)}
              data-phone-error-report={(undefined)}
            >
              {((
                <DialogHeader>
                  <DialogTitle>
                    <T>Error report</T>
                  </DialogTitle>
                </DialogHeader>
              ))}
              <div className="mx-6 mb-4 min-h-0 overflow-hidden rounded-lg border bg-muted/40">
                <ScrollArea className="max-h-[min(19rem,44dvh)]" viewportTabIndex={0}>
                  <pre className="p-3 font-pac-mono text-sm leading-5.5 wrap-anywhere whitespace-pre-wrap text-foreground">
                    {report}
                  </pre>
                </ScrollArea>
              </div>
              <DialogFooter>
                <Button size="lg" variant="outline" onClick={() => window.location.reload()}>
                  <T>Reload app</T>
                </Button>
                {copy}
              </DialogFooter>
            </DialogPopup>
          </Dialog>
        </div>
      </RecoveryScreen>
    </div>
  );
}
