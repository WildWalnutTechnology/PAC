import { useEffect, useState } from "react";
import type { FileEntry } from "@t3tools/pac-contracts";
import type { PacApi } from "../api";
import { entryKindOf } from "../desktop/desktop.logic";
import { DesktopGlyph } from "../desktop/glyphs";
import { useDesktopCache } from "../desktop/desktopStore";
import { readAppShortcut } from "./appShortcut";
import { FileFormatIcon } from "./FileFormatIcon";
import { usePacApi, usePacComputer } from "../usePacApi";

export function FileShortcutIcon(props: { entry: FileEntry; size: number }) {
  const api = usePacApi();
  const { computer } = usePacComputer();
  return <AppShortcutIcon {...props} api={api} computer={computer?.environmentId ?? null} />;
}

export function AppShortcutIcon({
  api,
  computer,
  entry,
  size,
}: {
  api: PacApi | null;
  computer: string | null;
  entry: FileEntry;
  size: number;
}) {
  const [loaded, setLoaded] = useState<{
    api: PacApi;
    path: string;
    revision: string;
    id: string;
  } | null>(null);
  const apps = useDesktopCache(computer).apps;
  const { path, mtime } = entry;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resolve this file's artwork from its ACO shortcut.
  useEffect(() => {
    if (!api) return;
    let current = true;
    void readAppShortcut(api, entry).then(
      (id) => {
        if (current && id) setLoaded({ api, path, revision: mtime, id });
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [api, entry, path, mtime]);
  if (!loaded || loaded.api !== api || loaded.path !== path || loaded.revision !== mtime)
    return <FileFormatIcon entry={entry} size={size} />;
  return (
    <DesktopGlyph
      appId={loaded.id}
      kind={entryKindOf(loaded.id)}
      icon={apps?.find((app) => app.id === loaded.id)?.icon}
      size={Math.round(size * 0.45)}
      artworkSize={size}
    />
  );
}
