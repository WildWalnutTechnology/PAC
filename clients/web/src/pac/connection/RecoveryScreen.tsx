import { lazy, Suspense, type ReactNode, useRef } from "react";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { loadRecoveryArtwork } from "./recoveryAssets";
import "./recoveryScreen.css";

const RecoveryArtwork = lazy(() => loadRecoveryArtwork());

export function RecoveryScreen({
  children,
  dashboard,
}: {
  readonly children: ReactNode;
  readonly dashboard?: boolean;
}) {
  const anchorRef = useRef<HTMLDivElement>(null);
  const appearance = useRenderedAppearance();

  if (dashboard)
    return (
      <main data-pac-recovery="" className="@container/canvas bg-pac-base">
        <div
          aria-hidden
          data-pac-native-titlebar=""
          className="pac-native-caption-space shrink-0"
        />
        <div data-pac-recovery-viewport="">
          <div className="mx-auto my-auto grid w-full max-w-[38rem] min-w-0 gap-8 py-6 @max-[30rem]/canvas:py-3">
            {children}
          </div>
        </div>
      </main>
    );
  return (
    <main data-pac-recovery="" className="bg-background">
      <div aria-hidden data-pac-recovery-artwork="">
        <Suspense fallback={null}>
          <RecoveryArtwork
            appearance={appearance}
            background="var(--background)"
            anchorRef={anchorRef}
          />
        </Suspense>
      </div>
      <div aria-hidden data-pac-native-titlebar="" className="pac-native-caption-space shrink-0" />
      <div data-pac-recovery-viewport="">
        <div data-pac-recovery-frame="">
          <div ref={anchorRef} aria-hidden data-pac-recovery-anchor="" />
          <div data-pac-recovery-content="">{children}</div>
        </div>
      </div>
    </main>
  );
}
