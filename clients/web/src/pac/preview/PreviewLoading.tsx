import { revealAfterPhoneWait } from "../cache/phoneReveal";
import { cn } from "~/lib/utils";
import { useGT } from "gt-react";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { usePendingReplyAsset } from "../chat/ReplyPreload";
import { PacLoader } from "../cache/PacLoading";

/** Keep the renderer mounted at its final size underneath an opaque loading surface. */
export function PreviewLoading({ retry }: { retry?: (() => void) | undefined }) {
  const gt = useGT();
  const pendingAsset = usePendingReplyAsset();
  const [slow, setSlow] = useState(false);
  const canRetry = retry !== undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- exposes a retry when a remote renderer stops responding
  useEffect(() => {
    if (!canRetry) return;
    const timer = setTimeout(() => setSlow(true), 15000);
    return () => clearTimeout(timer);
  }, [canRetry]);
  return (
    <div
      ref={pendingAsset}
      data-pac-preview-loading=""
      className="absolute inset-0 z-10 grid place-content-center justify-items-center gap-3 overflow-hidden bg-background"
    >
      <PacLoader page size="md" />
      {slow && retry ? (
        <button type="button" className="text-sm underline" onClick={retry}>
          {gt`Try again`}
        </button>
      ) : null}
    </div>
  );
}

/** Older artifacts only report load. Generated documents also report first paint from inside the sandbox. */
export function PaintedDocument({
  children,
  className,
  onPaint,
}: {
  onPaint?: (() => void) | undefined;
  children: ReactNode;
  className?: string | undefined;
}) {
  const [attempt, setAttempt] = useState(0);
  return (
    <DocumentAttempt
      key={attempt}
      className={className}
      onPaint={onPaint}
      retry={() => setAttempt(attempt + 1)}
    >
      {children}
    </DocumentAttempt>
  );
}

function DocumentAttempt({
  children,
  className,
  retry,
  onPaint,
}: {
  children: ReactNode;
  className?: string | undefined;
  retry: () => void;
  onPaint?: (() => void) | undefined;
}) {
  const [ready, setReady] = useState(false);
  const started = useRef<number | null>(null);
  const painted = useEffectEvent(() => {
    if (!ready)
      revealAfterPhoneWait(
        host.current?.querySelector<HTMLElement>("[data-pac-document-body]") ?? null,
        started.current,
      );
    setReady(true);
    onPaint?.();
  });
  const host = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- iframe load and paint messages arrive outside React
  useLayoutEffect(() => {
    const node = host.current;
    if (!node) return;
    started.current = performance.now();
    let preparing = false;
    let frame = 0;
    const iframe = node.querySelector("iframe");
    const reveal = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(painted);
      });
    };
    const load = () => {
      // Legacy pages have no paint notification. Allow queued bootstrap messages to arrive.
      frame = requestAnimationFrame(() => {
        if (!preparing) reveal();
      });
    };
    const message = (event: MessageEvent) => {
      if (!iframe?.contentWindow || event.source !== iframe.contentWindow) return;
      if (event.data?.method === "pac/preview-preparing") {
        preparing = true;
        iframe.contentWindow.postMessage({ method: "pac/await-preview-paint" }, "*");
        cancelAnimationFrame(frame);
      }
      if (event.data?.method === "pac/preview-painted") reveal();
    };
    iframe?.addEventListener("load", load);
    window.addEventListener("message", message);
    return () => {
      iframe?.removeEventListener("load", load);
      window.removeEventListener("message", message);
      cancelAnimationFrame(frame);
    };
  }, []);
  return (
    <div className={cn("relative", className)} ref={host}>
      <div data-pac-document-body="" className="size-full" inert={!ready}>
        {children}
      </div>
      {!ready && <PreviewLoading retry={retry} />}
    </div>
  );
}
