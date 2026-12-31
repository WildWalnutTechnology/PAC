import {
  createContext,
  use,
  useEffect,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useGT } from "gt-react";
import { observeIntersection } from "~/lib/observeIntersection";
import { PacLoader } from "../cache/PacLoading";
import { PacSkeleton } from "../PacSkeletons";

/** Shared only by rows of one reply in one mounted timeline. */
export class ReplyReadiness {
  private rows = 0;
  attach(groups: Map<string, ReplyReadiness>, id: string) {
    this.rows++;
    groups.set(id, this);
    return () => {
      if (--this.rows === 0 && groups.get(id) === this) groups.delete(id);
    };
  }
  private waiting = new Set<Element>();
  private revealed = false;
  private listeners = new Set<() => void>();
  pending = () => !this.revealed && this.waiting.size > 0;
  reveal = () => {
    this.revealed = true;
    for (const listener of this.listeners) listener();
  };
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  mark(element: Element, pending: boolean) {
    const before = this.pending();
    if (pending) this.waiting.add(element);
    else this.waiting.delete(element);
    if (before !== this.pending()) for (const listener of this.listeners) listener();
  }
}
export const ReplyPreloadContext = createContext<ReplyReadiness | null>(null);

export function ReplyPreload({
  groups,
  id,
  live = false,
  media = false,
  children,
}: {
  groups: Map<string, ReplyReadiness>;
  id: string;
  live?: boolean;
  media?: boolean;
  children: ReactNode;
}) {
  const [group] = useState(() => {
    let existing = groups.get(id);
    if (!existing) {
      existing = new ReplyReadiness();
      groups.set(id, existing);
    }
    return existing;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registration follows virtualized row lifetimes
  useLayoutEffect(() => group.attach(groups, id), [group, groups, id]);
  const waiting = useSyncExternalStore(group.subscribe, group.pending);
  const [openedLive, setOpenedLive] = useState(live);
  if (live && !openedLive) setOpenedLive(true);
  // On phones each attachment owns its measured slot. Keep the rest of the reply readable.
  const waitForAssets = !live && !openedLive && window.__pacFormFactor !== "phone";
  const pending = waiting && waitForAssets;
  const gt = useGT();
  return (
    <ReplyPreloadContext value={waitForAssets ? group : null}>
      <div className="relative">
        <div inert={pending}>{children}</div>
        {pending && (
          <div
            role="status"
            aria-label={gt`Loading`}
            data-pac-reply-loading=""
            className="absolute inset-0 z-10 overflow-clip bg-background px-1 py-2"
          >
            {media ? (
              <span className="absolute inset-0 grid place-content-center">
                <PacLoader />
              </span>
            ) : (
              <div className="sticky top-2">
                <PacSkeleton className="h-2.5 w-[62%]" />
                <PacSkeleton className="mt-2.5 h-2.5 w-[38%]" index={1} />
              </div>
            )}
            <SlowReplyAction onReveal={group.reveal} />
          </div>
        )}
      </div>
    </ReplyPreloadContext>
  );
}

function SlowReplyAction({ onReveal }: { onReveal: () => void }) {
  const gt = useGT();
  const [slow, setSlow] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- offer an explicit way to read the reply if a remote asset stalls
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 15000);
    return () => clearTimeout(timer);
  }, []);
  return slow ? (
    <button
      type="button"
      onClick={onReveal}
      className="relative z-10 rounded bg-background px-2 py-1 text-xs underline"
    >
      {gt`Show full message`}
    </button>
  ) : null;
}

/** Offscreen resources keep their own slot and never hold visible text. */
export function usePendingReplyAsset() {
  const group = use(ReplyPreloadContext);
  return (node: HTMLElement | null) => {
    if (!node || !group) return;
    const root = node.closest(".messages-timeline-scroll");
    const box = node.getBoundingClientRect();
    const viewport = root?.getBoundingClientRect();
    group.mark(
      node,
      box.height > 0 &&
        box.width > 0 &&
        box.right > (viewport?.left ?? 0) &&
        box.left < (viewport?.right ?? innerWidth) &&
        box.bottom > (viewport?.top ?? 0) &&
        box.top < (viewport?.bottom ?? innerHeight),
    );
    // Touching the scroll edge counts as intersecting even when no pixels are visible.
    // A positive threshold also reports the first visible sliver after that contact.
    const stop = observeIntersection(
      node,
      ({ intersectionRect }) =>
        group.mark(node, intersectionRect.width > 0 && intersectionRect.height > 0),
      { root, threshold: Number.EPSILON },
    );
    return () => {
      stop();
      group.mark(node, false);
    };
  };
}
