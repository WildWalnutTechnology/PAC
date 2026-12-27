/**
 * The one place PAC pages are registered. The route `/pac/<page>/<subpath>`
 * (routes/_chat.pac.$.tsx), the icon rail and the shell all read it; a page only fills in its
 * own folder's index.tsx. See README.md.
 */
import { PhoneBotOpening } from "./bots/PhoneBotOpening";
import { usePacCompact } from "./shell/pacPhone";
import { RemoteScreenLoading } from "./remote/RemoteScreenLoading";
import { useGT } from "gt-react";
import { type ComponentType, Suspense } from "react";
import { pageModule, PageSlot } from "./pageModule";
import { SETTINGS_PANELS } from "./settings/panels";

import {
  PacCardSkeleton,
  PacColumnSkeleton,
  PacContentSkeleton,
  PacConversationSkeleton,
  PacDocsSkeleton,
} from "./PacSkeletons";
import { PacPageColumn, PacPageFrame, PacPageMessage } from "./PacPageFrame";
import {
  isBotWorkPath,
  PAC_FULLSCREEN_PAGES,
  WORK_TASKS_SUBPATH,
  type PacPageId,
} from "./pages.logic";

export interface PacPageProps {
  /** The URL after `/pac/<page>/`, e.g. a folder path or a settings section; "" for none. */
  readonly subpath: string;
}

type PageModule = { readonly default: ComponentType<PacPageProps> };
type PageChunk = PacPageId | "work";

const LOADERS: Record<PageChunk, () => Promise<PageModule>> = {
  work: () =>
    import("./workspace/WorkProjectLanding").then((module) => ({
      default: module.WorkProjectLanding,
    })),
  bots: () => import("./bots").then((module) => ({ default: module.BotsPage })),
  files: () => import("./files").then((module) => ({ default: module.FilesPage })),
  create: () => import("./create").then((module) => ({ default: module.CreateAppPage })),
  space: () => import("./space").then((module) => ({ default: module.SpacePage })),
  docs: () => import("./docs").then((module) => ({ default: module.DocsPage })),
  desktop: () => import("./desktop").then((module) => ({ default: module.DesktopPage })),
  memory: () => import("./memory").then((module) => ({ default: module.MemoryPage })),
  computers: () => import("./settings/ComputersPage"),
  settings: () => import("./settings").then((module) => ({ default: module.SettingsPage })),
  onboarding: () => import("./onboarding").then((module) => ({ default: module.OnboardingPage })),
  remote: () => import("./remote").then((module) => ({ default: module.RemotePage })),
  app: () =>
    import("./desktop/StandaloneAppPage").then((module) => ({ default: module.StandaloneAppPage })),
};

const PAGES = new Map(
  (Object.keys(LOADERS) as PageChunk[]).map((id) => [id, pageModule(LOADERS[id])]),
);

/** The initial settings panel and the route code can arrive in parallel. */
export async function preloadPacPage(id: PageChunk): Promise<void> {
  const main = PAGES.get(id)!.preload();
  const panel =
    id === "computers"
      ? SETTINGS_PANELS.hardware
      : id === "settings"
        ? SETTINGS_PANELS.general
        : null;
  // The project column is a second lazy boundary inside Space.
  const overview = id === "space" ? import("./space/SpaceProjectOverview").catch(() => {}) : null;
  await Promise.all([main, panel?.preload(), overview]);
}

export function PacPage(props: { readonly id: PacPageId; readonly subpath: string }) {
  const chunk =
    props.id === "bots" && isBotWorkPath(props.subpath) && props.subpath !== WORK_TASKS_SUBPATH
      ? "work"
      : props.id;
  const fallback = <PacPageFallback id={props.id} subpath={props.subpath} />;
  const content = (
    <Suspense key={chunk} fallback={fallback}>
      <PageSlot page={PAGES.get(chunk)!} props={{ subpath: props.subpath }} fallback={fallback} />
    </Suspense>
  );
  return PAC_FULLSCREEN_PAGES.has(props.id) ? (
    <div data-pac-standalone-page="" className="flex min-h-0 min-w-0 flex-1 flex-col bg-pac-base">
      {content}
    </div>
  ) : (
    content
  );
}

/** The outline of a page while its code loads: its column where it has one, then its content. */
function PacPageFallback(props: { readonly id: PacPageId; readonly subpath: string }) {
  const gt = useGT();
  const compact = usePacCompact();
  switch (props.id) {
    case "docs":
      return (
        <PacPageFrame nativeCaption="always" className="pac-docs-page bg-sidebar">
          <PacDocsSkeleton />
        </PacPageFrame>
      );
    case "desktop":
    case "memory":
      return (
        <PacPageFrame>
          <PacCardSkeleton compact={props.id === "desktop"} />
        </PacPageFrame>
      );
    case "remote":
    case "app":
      return <RemoteScreenLoading />;
    case "bots":
      if (compact && !isBotWorkPath(props.subpath)) return <PhoneBotOpening path={props.subpath} />;
      if (isBotWorkPath(props.subpath)) {
        return (
          <div className="flex min-h-0 flex-1 bg-pac-base">
            <PacConversationSkeleton />
          </div>
        );
      }
      return (
        <PacPageFrame
          column={
            <PacPageColumn title={gt`BOTS`}>
              <PacColumnSkeleton />
            </PacPageColumn>
          }
        >
          <PacConversationSkeleton />
        </PacPageFrame>
      );
    case "files":
      return (
        <PacPageFrame
          column={
            <PacPageColumn title={gt({ context: "PAC section name" })`Files`}>
              <PacColumnSkeleton />
            </PacPageColumn>
          }
        >
          <PacContentSkeleton />
        </PacPageFrame>
      );
    case "create":
      return (
        <PacPageFrame
          column={
            <PacPageColumn title={gt`Applications`} toolbarSearch={{ label: gt`Search apps` }}>
              <PacColumnSkeleton />
            </PacPageColumn>
          }
        >
          <PacCardSkeleton />
        </PacPageFrame>
      );
    default:
      return (
        <PacPageFrame>
          <PacPageMessage busy />
        </PacPageFrame>
      );
  }
}
