import { useGT } from "gt-react";
import { useId, type CSSProperties, type ReactNode } from "react";

import { SetupAccountDetails } from "../account/SetupAccountDetails";
import { pacBridge, usePacSnapshot } from "../account/pacAccountStore";
import { guideStepCount } from "./onboarding.logic";
import { PacPillButton } from "./PacBackdrop";

export function GuideFooter(props: {
  step: number;
  waveFrom?: number | undefined;
  back: (() => void) | null;
  children: ReactNode;
}) {
  const gt = useGT();
  const gradient = useId();
  const wave = "M -700 24 H -58 C -23 24 -20 5 0 5 S 23 24 58 24 H 700";
  const center = (step: number) => ((step - 0.5) / guideStepCount) * 100 + "%";
  const account = usePacSnapshot()?.account.user;
  return (
    <footer data-pac-guide-footer="" className="relative mx-auto w-full shrink-0 px-6 pt-3">
      <div data-pac-guide-width="" className="mx-auto">
        <div
          className="mb-2"
          role="progressbar"
          aria-label={gt`Setup progress`}
          aria-valuemin={1}
          aria-valuemax={guideStepCount}
          aria-valuenow={props.step}
        >
          <svg
            aria-hidden="true"
            className="block h-4 w-full overflow-hidden"
            viewBox="0 0 700 28"
            preserveAspectRatio="none"
          >
            <defs>
              <linearGradient
                id={gradient}
                x1="-58"
                x2="58"
                y1="0"
                y2="0"
                gradientUnits="userSpaceOnUse"
              >
                <stop stopColor="var(--color-pac-fg)" stopOpacity=".14" />
                <stop offset=".28" stopColor="var(--pac-guide-wave-teal)" />
                <stop offset=".58" stopColor="var(--pac-guide-wave-sky)" />
                <stop offset=".75" stopColor="var(--color-pac-running-blue)" />
                <stop offset="1" stopColor="var(--color-pac-fg)" stopOpacity=".14" />
              </linearGradient>
            </defs>
            <g
              data-pac-guide-wave=""
              style={
                {
                  "--wave-from": center(props.waveFrom ?? props.step),
                  "--wave-to": center(props.step),
                } as CSSProperties
              }
              fill="none"
              stroke={`url(#${gradient})`}
            >
              <path
                d="M -58 24 C -23 24 -20 5 0 5 S 23 24 58 24"
                strokeWidth="3"
                opacity=".35"
                style={{ filter: "blur(3px)" }}
              />
              <path d={wave} strokeWidth="1.25" vectorEffect="non-scaling-stroke" />
            </g>
          </svg>
        </div>
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            {account && (
              <SetupAccountDetails
                compact
                account={account}
                onSignOut={() => void pacBridge()?.signOut()}
              />
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <PacPillButton variant="outline" disabled={!props.back} onClick={() => props.back?.()}>
              {gt`Previous step`}
            </PacPillButton>
            {props.children}
          </div>
        </div>
      </div>
    </footer>
  );
}
