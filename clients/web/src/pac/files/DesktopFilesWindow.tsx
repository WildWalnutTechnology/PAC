import { PanelLeftIcon } from "lucide-react";
import { observeResize } from "~/lib/observeResize";
import { useLayoutEffect, useRef, useState } from "react";
import { useGT } from "gt-react";
import { FILES, type FileEntry, type FileMeta } from "@t3tools/pac-contracts";
import { FileSurfaceFailure } from "~/components/files/fileSurfaceChrome";
import { PacComputerGate, PacPageFrame } from "../PacPageFrame";
import { PacContentSkeleton } from "../PacSkeletons";
import { FilesWorkspaceView, type FilesQuery } from "./index";
import { FileWindowVisible } from "./FileViews";
import { PacNavigationButtons } from "../shell/PacSidebarToolbar";
import { parentPath, filesSubpath } from "./files.logic";
import { usePacCompact } from "../shell/pacPhone";
import { usePacResource } from "../usePacApi";

/** Folder navigation belongs to this window, independently of the desktop route. */
export function DesktopFilesWindow(props: {
  target?: string | undefined;
  entry?: FileEntry | undefined;
  visible?: boolean;
}) {
  const gt = useGT();
  const locate = props.target?.startsWith("locate:") ?? false;
  const path = locate ? props.target?.slice("locate:".length) : props.target;
  const meta = usePacResource<FileMeta>(props.target && !props.entry ? FILES.meta : null, {
    query: { path: path ?? "" },
  });
  const initial = props.entry ?? meta.data?.entry;
  if (props.target && !initial)
    return (
      <PacPageFrame className="h-full min-h-0">
        <PacComputerGate placeholder={<PacContentSkeleton />}>
          {() =>
            meta.loading ? (
              <PacContentSkeleton />
            ) : (
              <FileSurfaceFailure
                message={meta.error?.message ?? gt`Could not open the file`}
                onRetry={meta.reload}
              />
            )
          }
        </PacComputerGate>
      </PacPageFrame>
    );
  return (
    <FileWindowVisible value={props.visible ?? null}>
      <DesktopFilesContent key={props.target ?? ""} initial={initial} locate={locate} />
    </FileWindowVisible>
  );
}

function DesktopFilesContent({
  initial,
  locate,
}: {
  initial: FileEntry | undefined;
  locate: boolean;
}) {
  const gt = useGT();
  const phone = usePacCompact();

  const host = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [drawer, setDrawer] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Track the desktop window width independently of the viewport.
  useLayoutEffect(
    () =>
      observeResize(host.current!, ([entry]) => {
        if (entry && entry.contentRect.width > 0) setNarrow(entry.contentRect.width < 760);
      }),
    [],
  );
  const overlay = phone || narrow;
  const visible = overlay ? drawer : !collapsed;
  const toggle = () => (overlay ? setDrawer(!drawer) : setCollapsed(!collapsed));
  const [history, setHistory] = useState(() => ({
    entries: [
      {
        subpath: initial
          ? filesSubpath({
              kind: "folder",
              path: initial.type === "dir" && !locate ? initial.path : parentPath(initial.path),
            })
          : "",
        rawSearch: {} as FilesQuery,
      },
    ],
    index: 0,
  }));
  const move = (delta: number) =>
    setHistory((prev) => ({
      ...prev,
      index: Math.min(prev.entries.length - 1, Math.max(0, prev.index + delta)),
    }));
  const navigation = {
    back: history.index > 0 ? () => move(-1) : null,
    forward: history.index < history.entries.length - 1 ? () => move(1) : null,
  };
  const sidebarButton = (
    <button
      type="button"
      aria-label={gt`Toggle Sidebar`}
      aria-expanded={visible}
      onClick={toggle}
      className="grid size-8 shrink-0 place-items-center rounded-md hover:bg-accent"
    >
      <PanelLeftIcon size={18} />
    </button>
  );
  return (
    <div ref={host} className="flex h-full min-h-0 min-w-0 flex-1">
      <FilesWorkspaceView
        {...history.entries[history.index]!}
        navigateTo={(subpath, rawSearch) => {
          setDrawer(false);
          setHistory((prev) => ({
            entries: [...prev.entries.slice(0, prev.index + 1), { subpath, rawSearch }],
            index: prev.index + 1,
          }));
        }}
        embedded={{
          navigation,
          sidebarButton,
          toggle,
          preview:
            history.entries.length === 1 && !locate && initial?.type !== "dir"
              ? initial
              : undefined,
          reveal: history.index === 0 && locate ? initial?.path : undefined,
          controls: (
            <>
              {!visible && sidebarButton}
              <PacNavigationButtons
                backLabel={gt`Back`}
                forwardLabel={gt`Forward`}
                {...navigation}
              />
            </>
          ),
          visible,
          overlay,
        }}
      />
    </div>
  );
}
