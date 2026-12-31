import { TouchLoading } from "../cache/PhoneLoading";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useGT } from "gt-react";
import { useState } from "react";
import { Button } from "~/components/ui/button";
import {
  Command,
  CommandDialog,
  CommandDialogPopup,
  CommandInput,
  CommandItem,
  CommandList,
} from "~/components/ui/command";
import { useRightPanelStore } from "~/rightPanelStore";
import { withAppName } from "../appNames";
import { hasDesktopWindow, matchesAppTitle } from "../desktop/desktop.logic";
import { useDesktopCache, useDesktopSync } from "../desktop/desktopStore";
import { DesktopGlyph } from "../desktop/glyphs";
import { usePacApiFor } from "../usePacApi";
import type { PacPanelSurfaces } from "./panelSurfaces";
import { compareDisplayNames } from "../messages";

type PanelHost = NonNullable<PacPanelSurfaces["desktop"]>;

export function usePanelAppPicker(surfaces: PacPanelSurfaces | undefined) {
  const [openFor, setOpenFor] = useState<string | null>(null);
  const host = surfaces?.desktop;
  const key = host?.computer.status === "online" ? scopedThreadKey(host.threadRef) : null;
  if (openFor !== null && openFor !== key) setOpenFor(null);
  return {
    pacSurfaces: key && surfaces ? { ...surfaces, onOpenApps: () => setOpenFor(key) } : surfaces,
    appPicker:
      host && key && key === openFor ? (
        <PanelAppPicker host={host} onClose={() => setOpenFor(null)} />
      ) : null,
  };
}

function PanelAppPicker({ host, onClose }: { host: PanelHost; onClose: () => void }) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const id = host.computer.environmentId;
  const api = usePacApiFor(id);
  const { reloadApps } = useDesktopSync(api, id);
  const { apps, appsError } = useDesktopCache(id);
  const choices = (apps ?? [])
    .filter(hasDesktopWindow)
    .map(withAppName)
    .filter((app) => matchesAppTitle(app.id, app.title, query))
    .toSorted((a, b) => compareDisplayNames(a.title, b.title));

  return (
    <CommandDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <CommandDialogPopup data-pac-task-dialog="" aria-label={gt`Apps`} className="overflow-hidden">
        <Command mode="none" value={query} onValueChange={setQuery} aria-label={gt`Apps`}>
          <CommandInput placeholder={gt`Search apps`} />
          <CommandList className="max-h-80 overflow-y-auto">
            {choices.length === 0 ? (
              <div className="px-3 py-6 text-center text-sm text-muted-foreground">
                {apps === undefined ? (
                  appsError && api ? (
                    <Button variant="outline" size="sm" onClick={reloadApps}>{gt`Retry`}</Button>
                  ) : api ? (
                    <TouchLoading />
                  ) : (
                    gt`This computer is offline.`
                  )
                ) : query.trim() ? (
                  gt`No apps match.`
                ) : (
                  gt`Nothing installed yet.`
                )}
              </div>
            ) : (
              choices.map((app) => (
                <CommandItem
                  key={app.id}
                  value={app.id}
                  onClick={() => {
                    onClose();
                    useRightPanelStore.getState().openPacApp(host.threadRef, {
                      appId: app.id,
                      title: app.title,
                    });
                  }}
                >
                  <DesktopGlyph kind="app" appId={app.id} icon={app.icon} size={20} />
                  <span className="min-w-0 flex-1 truncate">{app.title}</span>
                </CommandItem>
              ))
            )}
          </CommandList>
        </Command>
      </CommandDialogPopup>
    </CommandDialog>
  );
}
