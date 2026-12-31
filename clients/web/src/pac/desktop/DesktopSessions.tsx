import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import {
  createContext,
  lazy,
  Suspense,
  use,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { T } from "gt-react";
import { Button } from "~/components/ui/button";
import { RenderErrorBoundary } from "~/components/RenderErrorBoundary";
import { useStableCallback } from "~/hooks/useStableCallback";
import { createPortal } from "react-dom";
import { PacLoaderBlock } from "../cache/PacLoading";
import { pageModule, PageSlot } from "../pageModule";
import { PacComputerScope } from "../usePacApi";
import { PacWorkspaceScope } from "../workspaceScope";

type Surface = "desktop" | "docs";
type Place = "thumbnail" | "panel" | "page";
export type DesktopPresentation = {
  thread?: ScopedThreadRef | undefined;
  appTab?: { appId: string; title: string; target?: string; agentWindowId?: string } | undefined;
};
type Slot = DesktopPresentation & { place: Place };
type Attach = (
  id: EnvironmentId,
  surface: Surface,
  placement: Slot | null,
  slot: HTMLElement,
) => void;
const AttachDesktop = createContext<Attach | null>(null);
export const PreloadDocs = createContext<((id: EnvironmentId) => void | (() => void)) | null>(null);
/** The panel menu unmounts on selection. The rail owns the persistent overview and previews. */
type PickerAction = (id: EnvironmentId, action: "create" | "overview") => void;
export const DesktopPickerActions = createContext<RefObject<PickerAction | null> | null>(null);
// The desktop page already loaded this module before attaching its slot.
// Avoid another Suspense reveal delay when moving into the persistent portal.
const desktop = pageModule(() =>
  import("./index").then(({ DesktopContents }) => ({ default: DesktopContents })),
);
const loading = <PacLoaderBlock page className="h-full flex-1 items-center bg-pac-base" />;

const Docs = lazy(() => import("../docs").then(({ DocsContents }) => ({ default: DocsContents })));

function DocsSession({ visible }: { visible: boolean }) {
  const [attempt, setAttempt] = useState(0);
  return (
    <RenderErrorBoundary
      resetKeys={[visible, attempt]}
      fallback={
        visible ? (
          <div className="grid flex-1 place-items-center">
            <Button variant="outline" onClick={() => setAttempt((n) => n + 1)}>
              <T>Try again</T>
            </Button>
          </div>
        ) : null
      }
    >
      <Docs visible={visible} />
    </RenderErrorBoundary>
  );
}

interface Session {
  surface: Surface;
  id: EnvironmentId;
  container: HTMLDivElement;
  slots: Map<HTMLElement, Slot>;
  placement: Slot | null;
  speculative?: boolean;
}

function createSession(id: EnvironmentId, surface: Surface): Session {
  const container = document.createElement("div");
  container.className = "flex h-full min-h-0 min-w-0 flex-1 flex-col";
  return { id, surface, container, slots: new Map(), placement: null };
}

/** Move a connected renderer before React removes its old slot. Atomic moves keep iframe documents alive. */
function position(session: Session, parking: HTMLElement) {
  const slots = [...session.slots];
  const destination = (["page", "panel", "thumbnail"] as const).flatMap((place) =>
    slots.filter(([, mode]) => mode.place === place),
  )[0];
  const parent = destination?.[0] ?? parking;
  session.placement = destination?.[1] ?? null;
  if (session.container.parentNode === parent) return;
  if (
    session.container.isConnected &&
    parent.isConnected &&
    typeof parent.moveBefore === "function"
  ) {
    parent.moveBefore(session.container, null);
  } else {
    parent.appendChild(session.container);
  }
}

export function DesktopSessions({
  children,
  owned = null,
}: {
  children: ReactNode;
  owned?: readonly { readonly environmentId: EnvironmentId }[] | null;
}) {
  const parking = useRef<HTMLDivElement>(null);
  const picker = useRef<PickerAction>(null);
  const [sessions] = useState(() => new Map<string, Session>());
  const [portals, setPortals] = useState<Omit<Session, "slots">[]>([]);
  const publish = useStableCallback(() =>
    setPortals(
      Array.from(sessions.values(), ({ id, surface, container, placement }) => ({
        id,
        surface,
        container,
        placement,
      })),
    ),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- discard parked frames when their computer leaves the signed-in account.
  useLayoutEffect(() => {
    if (!owned) return;
    let removed = false;
    for (const [key, session] of sessions) {
      if (owned.some((entry) => entry.environmentId === session.id)) continue;
      session.container.remove();
      sessions.delete(key);
      removed = true;
    }
    if (removed) publish();
  }, [owned, publish, sessions]);
  const preloadDocs = useStableCallback((id: EnvironmentId) => {
    const key = `docs:${id}`;
    if (
      !parking.current ||
      sessions.has(key) ||
      (owned && !owned.some((c) => c.environmentId === id))
    )
      return;
    const session = createSession(id, "docs");
    session.speculative = true;
    sessions.set(key, session);
    position(session, parking.current);
    publish();
    return () => {
      // Once visited, this is the user's editor and may have unsaved work.
      if (!session.speculative || sessions.get(key) !== session) return;
      sessions.delete(key);
      session.container.remove();
      publish();
    };
  });
  const attach: Attach = useStableCallback((id, surface, placement, slot) => {
    // The rail editor can coexist with a desktop thumbnail on the same computer.
    const key = `${surface}:${id}`;
    let session = sessions.get(key);
    if (!session) {
      if (!placement) return;
      session = createSession(id, surface);
      sessions.set(key, session);
    }
    if (placement) {
      session.speculative = false;
      session.slots.set(slot, placement);
    } else session.slots.delete(slot);
    position(session, parking.current ?? slot);
    publish();
  });
  return (
    <AttachDesktop value={attach}>
      <div ref={parking} hidden inert aria-hidden />
      <PreloadDocs value={typeof Element.prototype.moveBefore === "function" ? preloadDocs : null}>
        <DesktopPickerActions value={picker}>{children}</DesktopPickerActions>
      </PreloadDocs>
      {portals.map(({ id, surface, container, placement }) =>
        createPortal(
          <PacWorkspaceScope value={id}>
            <PacComputerScope value={id}>
              <Suspense fallback={loading}>
                {surface === "docs" ? (
                  <DocsSession visible={placement !== null} />
                ) : (
                  <PageSlot
                    page={desktop}
                    fallback={loading}
                    props={{
                      subpath: "",
                      ...placement,
                      embedded: placement?.place !== "page",
                      miniature: !placement || placement.place === "thumbnail",
                      parked: placement === null,
                    }}
                  />
                )}
              </Suspense>
            </PacComputerScope>
          </PacWorkspaceScope>,
          container,
          `${surface}:${id}`,
        ),
      )}
    </AttachDesktop>
  );
}

export function DesktopSessionSlot({
  id,
  place,
  surface = "desktop",
  fallback,
  thread,
  appTab,
}: DesktopPresentation & {
  id: EnvironmentId;
  place: Place;
  surface?: Surface;
  fallback: ReactNode;
}) {
  const host = use(AttachDesktop);
  // A non-atomic move would reload Docs with an already spent gateway ticket.
  const attach =
    surface === "docs" && typeof Element.prototype.moveBefore !== "function" ? null : host;
  const ref = useRef<HTMLDivElement>(null);
  // Detach only when the slot leaves this computer. Presentation updates happen in place.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- park the live renderer before React removes its host.
  useLayoutEffect(() => {
    const slot = ref.current;
    if (slot && attach) return () => attach(id, surface, null, slot);
  }, [attach, id, surface]);

  const environmentId = thread?.environmentId;
  const threadId = thread?.threadId;
  const appId = appTab?.appId;
  const title = appTab?.title;
  const target = appTab?.target;
  const agentWindowId = appTab?.agentWindowId;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publish the current host and presentation before paint.
  useLayoutEffect(() => {
    if (!ref.current || !attach) return;
    attach(
      id,
      surface,
      {
        place,
        thread:
          environmentId !== undefined && threadId !== undefined
            ? { environmentId, threadId }
            : undefined,
        appTab:
          appId !== undefined && title !== undefined
            ? {
                appId,
                title,
                ...(target !== undefined && { target }),
                ...(agentWindowId && { agentWindowId }),
              }
            : undefined,
      },
      ref.current,
    );
  }, [attach, id, surface, place, environmentId, threadId, appId, title, target, agentWindowId]);
  return attach ? (
    <div ref={ref} className="flex h-full min-h-0 min-w-0 flex-1 flex-col" />
  ) : (
    fallback
  );
}
