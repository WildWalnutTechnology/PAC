import { T } from "gt-react";
import type { ReactNode } from "react";

import { ScrollArea } from "~/components/ui/scroll-area";

import { PacSignInVisual } from "../account/PacSignInVisual";
import { OnboardingNumber } from "./OnboardingNumber";
import { PacBackdrop, PickerGlitchField } from "./PacBackdrop";

export function ComputerSetupPage(props: {
  readonly children: ReactNode;
  readonly accountName?: string | null;
  readonly connecting?: boolean;
  readonly returning?: boolean;
  readonly toolbar?: ReactNode;
  readonly footer?: ReactNode;
}) {
  const name = props.accountName?.trim();
  return (
    <PacBackdrop
      variant={props.returning ? "sign-in" : "setup"}
      connecting={props.connecting === true}
    >
      {props.returning && (
        <PacSignInVisual
          status="signed-in"
          field={<PickerGlitchField mode={props.connecting ? "connecting" : "scrolling"} />}
        />
      )}
      <main
        data-pac-computer-picker=""
        data-returning={props.returning || undefined}
        className="relative flex min-h-0 flex-1 flex-col"
      >
        {!props.returning && (
          <header data-pac-picker-hero="">
            <div data-pac-picker-number="">
              <OnboardingNumber number="01" />
            </div>
            {name ? (
              <p data-pac-picker-greeting="" lang="en">
                {/* oxlint-disable-next-line t3code/no-untranslated-copy -- the design greets in English in every language (lang="en") */}
                Hi, <bdi>{name}</bdi>
              </p>
            ) : null}
            <h1 data-pac-picker-title="">
              <T>Choose a computer</T>
            </h1>
          </header>
        )}
        {props.toolbar}
        <ScrollArea
          data-pac-list-region=""
          scrollFade
          observeContent
          className="min-h-0 flex-1 [contain:paint] **:data-[slot=scroll-area-viewport]:[--fade-size:min(96px,35%)]"
        >
          <section className="mx-auto box-content flex max-w-6xl flex-col items-center px-6 pb-10 text-center">
            {props.children}
          </section>
        </ScrollArea>
        {props.footer}
      </main>
    </PacBackdrop>
  );
}
