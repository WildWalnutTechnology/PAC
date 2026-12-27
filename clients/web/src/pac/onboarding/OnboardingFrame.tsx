import { type Msg, msg } from "gt-react";
import { createContext, useContext, type ReactNode } from "react";
import { GuideFooter } from "./GuideFooter";
import type { OnboardingConfiguration } from "./onboarding.logic";

import { ScrollArea } from "~/components/ui/scroll-area";
import { cn } from "~/lib/utils";

export const ONBOARDING_STEP_TITLES = {
  harness: msg({ context: "PAC setup step: coding agents" })`Harness`,
  "local-control": msg({ context: "PAC setup step" })`Local control`,
  devices: msg({ context: "PAC setup step" })`Install the App`,
} as const satisfies Record<OnboardingConfiguration, string | Msg>;

export const GuideLayout = createContext<{
  step: number;
  waveFrom: number | undefined;
  header: ReactNode;
  close: ReactNode;
} | null>(null);

export function OnboardingFrame(props: {
  readonly back?: (() => void) | null;
  readonly title: ReactNode;
  readonly subtitle?: ReactNode;
  readonly scrollBody?: boolean;
  readonly headerAction?: ReactNode;
  readonly actions: ReactNode;
  readonly children?: ReactNode;
}) {
  const layout = useContext(GuideLayout);
  if (!layout) throw new Error("Missing guide layout");
  const content = (
    <main
      data-pac-guide-fixed={props.scrollBody ? "" : undefined}
      className={cn("relative w-full pb-5", props.scrollBody && "flex min-h-0 flex-1 flex-col")}
    >
      {layout.header}
      <div
        data-pac-guide-panel=""
        data-pac-guide-width=""
        className={cn(
          "relative mx-auto w-[calc(100%-3rem)] rounded-2xl border border-pac-fg/10 p-5 text-left sm:p-8",
          props.scrollBody && "flex min-h-0 flex-col",
        )}
      >
        {layout.close}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <h2 className="text-2xl leading-tight font-semibold text-pac-fg">{props.title}</h2>
          {props.headerAction}
        </div>
        {props.subtitle ? (
          <p className="mt-1.5 text-sm leading-5 text-pac-muted">{props.subtitle}</p>
        ) : null}
        {props.children ? (
          <ScrollArea scrollFade observeContent radius="none" className="mt-5 h-auto">
            {props.children}
          </ScrollArea>
        ) : null}
      </div>
    </main>
  );
  return (
    <>
      {props.scrollBody ? (
        content
      ) : (
        <ScrollArea scrollFade observeContent className="min-h-0 flex-1">
          {content}
        </ScrollArea>
      )}
      <GuideFooter waveFrom={layout.waveFrom} step={layout.step} back={props.back ?? null}>
        {props.actions}
      </GuideFooter>
    </>
  );
}
