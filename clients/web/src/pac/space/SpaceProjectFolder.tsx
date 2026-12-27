import type { EnvironmentId } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { ChevronLeftIcon } from "lucide-react";
import { useRef, useState } from "react";
import { usePaperTouch } from "../shell/pacPhone";
import FileBrowserPanel from "~/components/files/FileBrowserPanel";
import { useProjectFileQuery } from "~/components/files/projectFilesQueryState";
import {
  Dialog,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";

/** Workspaces outside PAC Files' home directory use the project's own file API. */
export default function SpaceProjectFolder(props: {
  environmentId: EnvironmentId;
  cwd: string;
  initialPath?: string | undefined;
  onClose: () => void;
}) {
  const gt = useGT();
  const touch = usePaperTouch();
  const titleRef = useRef<HTMLDivElement>(null);
  const resolve = useMessages();
  const [path, setPath] = useState<string | null>(props.initialPath ?? null);
  const file = useProjectFileQuery(props.environmentId, props.cwd, path, path !== null, resolve);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup
        data-pac-task-dialog=""
        className="w-full max-w-4xl"
        {...(touch ? { initialFocus: titleRef, variant: "solid" as const } : {})}
        data-pac-project-folder={touch ? "touch" : undefined}
      >
        <DialogHeader>
          <div ref={titleRef} tabIndex={-1} className="flex min-w-0 items-center outline-none">
            {touch && path && (
              <button
                type="button"
                className="-ms-3 grid size-11 shrink-0 place-items-center sm:hidden"
                aria-label={gt`Project files`}
                onClick={() => setPath(null)}
              >
                <ChevronLeftIcon size={20} />
              </button>
            )}
            <DialogTitle>{gt`Project files`}</DialogTitle>
          </div>
        </DialogHeader>
        <DialogPanel>
          <div
            data-selected={path ? "" : undefined}
            data-pac-project-file-split={touch ? "" : undefined}
            className={
              touch
                ? undefined
                : "grid max-h-96 min-h-48 overflow-auto rounded-pac-card border border-border bg-card sm:grid-cols-2"
            }
          >
            <FileBrowserPanel
              touchRows={touch}
              environmentId={props.environmentId}
              cwd={props.cwd}
              projectName={props.cwd.split("/").pop() || props.cwd}
              selectedPath={path}
              selectedPathRevealId={0}
              onOpenFile={setPath}
              workspaceMutationId={null}
            />
            {path && (
              <div key={path} className="min-h-0 min-w-0 overflow-auto overscroll-contain p-3">
                <h3 className="break-all text-xs font-medium">{path}</h3>
                <pre
                  className={
                    touch
                      ? "mt-3 text-sm leading-relaxed"
                      : "mt-2 whitespace-pre-wrap break-words text-xs"
                  }
                >
                  {file.data?.contents ?? file.error ?? gt`Loading…`}
                </pre>
              </div>
            )}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
