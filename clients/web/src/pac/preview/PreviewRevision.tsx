import { createContext, use, useLayoutEffect, useState, type ReactNode } from "react";

const OnPaint = createContext<(() => void) | null>(null);

/** The preview renderer calls this after its first canvas/image is ready, or when an error can be shown. */
export function usePreviewPainted(ready: boolean) {
  const report = use(OnPaint);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- swap the pending file revision before the browser paints it
  useLayoutEffect(() => {
    if (ready) report?.();
  }, [ready, report]);
}

/** The caller keys this by file and computer. Only revisions of that same file share a surface. */
export function PreviewRevision({ revision, children }: { revision: string; children: ReactNode }) {
  const parentPainted = use(OnPaint);
  const [shown, setShown] = useState({ revision, children });
  const switching = shown.revision !== revision;
  if (!switching && shown.children !== children) setShown({ revision, children });
  return (
    <div className="relative flex size-full min-h-0 flex-1 flex-col">
      {[...(switching ? [shown.revision] : []), revision].map((key) => {
        const pending = switching && key === revision;
        return (
          <div
            key={key}
            inert={pending}
            className={
              pending
                ? "pointer-events-none absolute inset-0 flex flex-col opacity-0"
                : "flex min-h-0 flex-1 flex-col"
            }
          >
            <OnPaint value={pending ? () => setShown({ revision, children }) : parentPainted}>
              {key === revision ? children : shown.children}
            </OnPaint>
          </div>
        );
      })}
    </div>
  );
}
