import type { FileEntry } from "@t3tools/pac-contracts";
import {
  AppWindowIcon,
  DownloadIcon,
  FileTextIcon,
  GitBranchIcon,
  ImagesIcon,
  MonitorIcon,
  MusicIcon,
  PlaySquareIcon,
  UsersIcon,
} from "lucide-react";
import { DesktopGlyph } from "../desktop/glyphs";
import { usePacApi } from "../usePacApi";
import { fileKind, isAppShortcut } from "./files.logic";
import { FilePreviewArt } from "./parts";
import { FileFormatIcon } from "./FileFormatIcon";

const folderGlyphs = new Map(
  Object.entries({
    desktop: <MonitorIcon size={29} strokeWidth={1.8} />,
    documents: <FileTextIcon size={29} strokeWidth={1.8} />,
    downloads: <DownloadIcon size={29} strokeWidth={1.8} />,
    projects: <GitBranchIcon size={29} strokeWidth={1.8} />,
    applications: <AppWindowIcon size={29} strokeWidth={1.8} />,
    shared: <UsersIcon size={29} strokeWidth={1.8} />,
    pictures: <ImagesIcon size={29} strokeWidth={1.8} />,
    videos: <PlaySquareIcon size={29} strokeWidth={1.8} />,
    movies: <PlaySquareIcon size={29} strokeWidth={1.8} />,
    music: <MusicIcon size={29} strokeWidth={1.8} />,
  }),
);

export function PhoneFolderArt({ name }: { readonly name: string }) {
  return (
    <span data-pac-phone-folder="" aria-hidden="true">
      <svg viewBox="0 0 100 80">
        <path
          d="M0 11Q0 2 9 2H34Q40 2 44 6L48 10H91Q100 10 100 19V67Q100 76 91 76H9Q0 76 0 67Z"
          fill="var(--phone-folder-back)"
        />
        <rect x="4" y="16" width="92" height="52" rx="6" fill="var(--phone-folder-paper)" />
        <rect x="1" y="20" width="98" height="57" rx="8" fill="var(--phone-folder-front)" />
        <rect x="1" y="21" width="98" height="55" rx="8" fill="var(--color-white)" opacity=".08" />
      </svg>
      {folderGlyphs.get(name.toLowerCase())}
    </span>
  );
}

export function PhoneFileArt({
  entry,
  large = false,
}: {
  readonly entry: FileEntry | Pick<FileEntry, "type" | "name">;
  readonly large?: boolean;
}) {
  const api = usePacApi();
  const kind = fileKind(entry);
  const fullEntry = "path" in entry ? entry : null;
  if (kind === "folder") return <PhoneFolderArt name={entry.name} />;
  if (fullEntry && isAppShortcut(fullEntry))
    return <FilePreviewArt api={api} entry={fullEntry} size={128} iconSize={large ? 72 : 40} />;
  const app =
    kind === "doc" || kind === "pdf"
      ? "pac.docs"
      : kind === "sheet"
        ? "pac.sheets"
        : kind === "slides"
          ? "pac.slides"
          : null;
  const fallback = app ? (
    <span data-pac-phone-leaf={kind}>
      {kind !== "sheet" && <span>{entry.name.replace(/\.[^.]+$/, "")}</span>}
    </span>
  ) : (
    <FileFormatIcon entry={entry} size={large ? 94 : 47} />
  );
  return (
    <span data-pac-phone-art={large ? "large" : "small"} aria-hidden="true">
      <span data-pac-phone-page={kind}>
        {fullEntry && (large || kind === "image") ? (
          <FilePreviewArt api={api} entry={fullEntry} size={256} fallback={fallback} />
        ) : (
          fallback
        )}
      </span>
      {app && (
        <span data-pac-phone-format="">
          <DesktopGlyph kind="app" appId={app} size={large ? 25 : 13} />
        </span>
      )}
    </span>
  );
}
