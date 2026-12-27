import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { FILES, type FileEntry, type FileListResponse } from "@t3tools/pac-contracts";
import { part, plural, useGT } from "gt-react";
import { type ReactNode, useEffect, useEffectEvent, useRef, useState } from "react";

import { pacCacheKey, pacReadName, usePacCached } from "../cache/pacCache";
import { FileFolderIcon } from "./FileFolderIcon";
import { usePacCompact } from "../shell/pacPhone";
import { PhoneFolderArt } from "./PhoneFileArt";
import { fileKind, folderListingQuery, type FileKind } from "./files.logic";
import { FolderCardGlyph } from "./FolderCardGlyph";
import imageSample from "./folder-image.jpg";
import videoSample from "./folder-video.jpg";
import { FileGridName, thumbPath, useBlob } from "./parts";

type PreviewEntry = Pick<FileEntry, "name" | "type"> & { path?: string; mtime?: string };

function representativeFiles(entries: ReadonlyArray<PreviewEntry>) {
  const kinds = new Map<FileKind, { entry: PreviewEntry; count: number }>();
  for (const entry of entries) {
    const kind = fileKind(entry);
    const group = kinds.get(kind);
    if (group === undefined) {
      kinds.set(kind, { entry, count: 1 });
    } else {
      group.count += 1;
      if ((entry.mtime ?? "") > (group.entry.mtime ?? "")) group.entry = entry;
    }
  }
  return Array.from(kinds, ([kind, group]) => ({ kind, ...group }))
    .sort((a, b) => b.count - a.count || (b.entry.mtime ?? "").localeCompare(a.entry.mtime ?? ""))
    .slice(0, 3);
}

function FolderContentCard(props: { readonly entry: PreviewEntry; readonly kind: FileKind }) {
  const { url } = useBlob(
    props.kind === "image" && props.entry.path
      ? thumbPath(props.entry.path, 64, props.entry.mtime)
      : null,
    { cache: true },
  );
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  return (
    <span data-folder-content={props.kind}>
      {props.kind === "image" ? (
        <img
          alt=""
          src={url && url !== failedUrl ? url : imageSample}
          draggable={false}
          onError={() => setFailedUrl(url)}
        />
      ) : props.kind === "video" ? (
        <>
          <img alt="" src={videoSample} draggable={false} />
          <svg data-video-play="" viewBox="0 0 28 28">
            <circle cx="14" cy="14" r="13" fill="var(--color-pac-base)" opacity=".62" />
            <path d="M11 8.5 20 14l-9 5.5Z" fill="var(--color-white)" />
          </svg>
        </>
      ) : props.kind !== "folder" ? (
        <FolderCardGlyph kind={props.kind} />
      ) : null}
    </span>
  );
}

function NestedFolderCard() {
  return (
    <span data-folder-content="folder">
      <svg viewBox="0 0 58 46" stroke="var(--folder-nested-rim)" strokeWidth="1.2">
        <path
          d="M2 36V9Q2 3 8 3H22Q25 3 28 6L32 9H50Q56 9 56 15V36Q56 42 50 42H8Q2 42 2 36Z"
          fill="var(--folder-nested-fill)"
        />
        <path d="M2 24Q2 19 8 19H25Q28 19 31 16H50Q56 16 56 22" fill="none" />
      </svg>
    </span>
  );
}

export function FolderContentsIcon(props: {
  readonly entry: FileEntry;
  readonly scope: string | null;
  readonly onVisible: (entry: FileEntry) => void;
  readonly nameSlot?: ReactNode;
}) {
  const key =
    props.scope === null
      ? null
      : pacCacheKey(props.scope, pacReadName(FILES.list, folderListingQuery(props.entry.path)));
  const icon = useRef<HTMLDivElement>(null);
  const requestPreview = useEffectEvent(() => props.onVisible(props.entry));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- request a preview when the observed folder enters the viewport.
  useEffect(() => {
    if (!key || !icon.current) return;
    const observer = new IntersectionObserver(
      ([item]) => {
        if (item?.isIntersecting) {
          observer.disconnect();
          requestPreview();
        }
      },
      { rootMargin: "120px" },
    );
    observer.observe(icon.current);
    return () => observer.disconnect();
  }, [key]);
  const listing = usePacCached<FileListResponse>(key)?.data;
  return (
    <FolderPreview
      name={props.entry.name}
      nameSlot={props.nameSlot}
      iconRef={icon}
      entries={listing?.entries}
      complete={!listing?.nextCursor}
    />
  );
}

export function FolderPreview(props: {
  name: string;
  entries: readonly PreviewEntry[] | undefined;
  complete: boolean;
  nameSlot?: ReactNode;
  iconRef?: React.Ref<HTMLDivElement>;
}) {
  const gt = useGT();
  const phone = usePacCompact();
  const { entries, iconRef } = props;
  if (phone) {
    return (
      <>
        <div
          ref={iconRef}
          data-file-grid-icon=""
          className="flex max-w-full items-center justify-center"
        >
          <PhoneFolderArt name={props.name} />
        </div>
        {props.nameSlot ?? <FileGridName name={props.name} />}
        {entries && props.complete && (
          <span data-pac-files-caption="">
            {gt`${plural({ count: entries.length }, { "=1": "1 item", other: part`${{ count: entries.length }} items` })}`}
          </span>
        )}
      </>
    );
  }
  const files = entries === undefined ? [] : representativeFiles(entries);
  const onlySubfolders = files.length === 1 && files[0]?.kind === "folder";
  const classified = files.filter(({ kind }) => kind !== "folder");
  const primary = classified[0];
  const extensions = classified.slice(0, files.length === 2 ? 2 : 1).map(({ entry }) => {
    const extension = /\.([a-z0-9]{1,8})$/i.exec(entry.name)?.[1]?.toUpperCase();
    return extension === "MARKDOWN" ? "MD" : (extension ?? "FILE");
  });
  const format = extensions.join(" · ");
  const backingCards = 3 - files.length;
  const folderCount = entries?.filter((entry) => entry.type === "dir").length ?? 0;
  const fileCount = (entries?.length ?? 0) - folderCount;
  const count =
    entries === undefined || !props.complete
      ? null
      : [
          fileCount > 0 || folderCount === 0
            ? gt`${plural({ count: fileCount }, { "=1": "1 file", other: part`${{ count: fileCount }} files` })}`
            : null,
          folderCount > 0
            ? gt`${plural({ count: folderCount }, { "=1": "1 subfolder", other: part`${{ count: folderCount }} subfolders` })}`
            : null,
        ]
          .filter(Boolean)
          .join(" · ");
  return (
    <>
      <div
        ref={iconRef}
        data-file-grid-icon=""
        className="flex h-24 w-28 max-w-full items-center justify-center rounded-lg"
      >
        <FileFolderIcon
          size={92}
          className="text-muted-foreground"
          preview={{
            kind: primary?.kind ?? "file",
            format: format.length > 11 ? (extensions[0] ?? null) : format || null,
          }}
          contents={
            entries?.length !== 0 ? (
              <span data-folder-part="contents">
                {Array.from({ length: backingCards }, (_, index) =>
                  onlySubfolders ? (
                    <NestedFolderCard key={index} />
                  ) : primary ? (
                    <FolderContentCard key={index} entry={primary.entry} kind={primary.kind} />
                  ) : (
                    <span key={index} data-folder-backing="" />
                  ),
                )}
                {files.map(({ kind, entry }) =>
                  kind === "folder" ? (
                    <NestedFolderCard key={kind} />
                  ) : (
                    <FolderContentCard key={kind} kind={kind} entry={entry} />
                  ),
                )}
              </span>
            ) : undefined
          }
        />
      </div>
      <div className="flex w-full min-w-0 flex-col gap-0.5">
        {props.nameSlot ?? <FileGridName name={props.name} />}
        {count !== null && (
          <SharedTooltipTrigger
            render={<span className="truncate text-xs text-muted-foreground" />}
            label={count}
          >
            {count}
          </SharedTooltipTrigger>
        )}
      </div>
    </>
  );
}
