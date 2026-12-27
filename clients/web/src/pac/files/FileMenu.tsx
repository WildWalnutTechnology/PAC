import { useFileOpenWith } from "./useFileOpenWith";
import { FILE_COLOR_TAGS, fileTagLabel } from "./fileColorTags";
import { FileTagDot } from "./parts";
/** The right-click menus of the listing: a file or folder (files-context-menu), and the blank space. */
import type { FileEntry } from "@t3tools/pac-contracts";
import { T, useGT } from "gt-react";
import type { ReactNode } from "react";
import {
  CopyIcon,
  DownloadIcon,
  ExternalLinkIcon,
  EyeIcon,
  FolderInputIcon,
  FolderPlusIcon,
  FolderSearchIcon,
  FolderUpIcon,
  InfoIcon,
  LayoutGridIcon,
  BotIcon,
  PanelTopIcon,
  PencilIcon,
  Share2Icon,
  ShareIcon,
  StarIcon,
  TagIcon,
  Trash2Icon,
  UploadIcon,
} from "lucide-react";

import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemLabel,
  MenuPopup,
  MenuSeparator,
  MenuShortcut,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
} from "~/components/ui/menu";

import { PacPlaceIcon } from "../workspace/PlaceIcon";
import { usePacCompact } from "../shell/pacPhone";
import type { PacFilesUploadSource } from "./attachSources.logic";
import { useFavoriteFolders } from "./useFavoriteFolders";
import { useTags } from "./useFilesData";
import { PhoneFileArt } from "./PhoneFileArt";

export interface MenuTarget {
  readonly entry: FileEntry;
  readonly point: { readonly x: number; readonly y: number };
}

const pointAnchor = (point: { readonly x: number; readonly y: number }) => ({
  getBoundingClientRect: () => DOMRect.fromRect({ x: point.x, y: point.y, width: 0, height: 0 }),
});

function FileMenuContents({
  preview,
  children,
}: {
  preview: FileEntry | null;
  children: ReactNode;
}) {
  if (!preview) return children;
  return (
    <>
      <div data-file-context-preview="" aria-hidden="true">
        <PhoneFileArt entry={preview} large />
        <span className="max-w-full truncate">{preview.name}</span>
      </div>
      <div data-file-context-actions="" role="group" aria-label={preview.name} tabIndex={0}>
        {children}
      </div>
    </>
  );
}

export function FileMenu(props: {
  readonly target: MenuTarget | null;
  /** Everything selected; the menu acts on all of them where that makes sense. */
  readonly selected: ReadonlyArray<FileEntry>;
  readonly hasDesktop: boolean;
  readonly onClose: () => void;
  readonly onOpen: (entry: FileEntry) => void;
  /** 在新标签打开: the app's window on the desktop when one opens it, else a browser tab. */
  readonly onOpenInNewTab: (entry: FileEntry, appId: string | null) => void;
  readonly onPreview: (entry: FileEntry) => void;
  /** 查看详情: the only way the details panel opens. */
  readonly onShowDetails: (entry: FileEntry) => void;
  readonly onOpenWith: (entry: FileEntry, appId: string) => void;
  /** 在文件夹中显示: null where the listing already is that folder. */
  readonly onReveal: ((entry: FileEntry) => void) | null;
  /** 下载: each file to this device, a folder as .tar. */
  readonly onDownload: (entries: ReadonlyArray<FileEntry>) => void;
  /** 发给 Bot…: files only; null when there is no Bot service. */
  readonly onSendToBot: ((entries: ReadonlyArray<FileEntry>) => void) | null;
  readonly onRename: (entry: FileEntry) => void;
  readonly onMove: (entries: ReadonlyArray<FileEntry>) => void;
  readonly onTagsChange: (entry: FileEntry, tags: ReadonlyArray<string>) => void;
  readonly onNewTag: (entry: FileEntry) => void;
  readonly onCopyPath: (entry: FileEntry) => void;
  /** 共享…: a download link (files only). */
  readonly onShare: (entry: FileEntry) => void;
  readonly onTrash: (entries: ReadonlyArray<FileEntry>) => void;
}) {
  const gt = useGT();
  const phone = usePacCompact();
  const entry = props.target?.entry ?? null;
  const isFile = entry !== null && entry.type !== "dir";
  const openWith = useFileOpenWith(entry, props.hasDesktop);
  const favorites = useFavoriteFolders();
  const allTags = useTags();
  const targets =
    entry !== null && props.selected.some((selected) => selected.path === entry.path)
      ? props.selected
      : entry !== null
        ? [entry]
        : [];
  const many = targets.length > 1;
  const canSendToBot =
    props.onSendToBot !== null && targets.some((target) => target.type !== "dir");
  const apps = props.hasDesktop ? (openWith?.apps.filter((app) => app.installed) ?? []) : [];
  const canPreview = isFile && Boolean(openWith?.preview);
  const tags = entry?.tags ?? [];
  const tagNames = [
    ...new Set([...FILE_COLOR_TAGS, ...(allTags.data?.tags.map((tag) => tag.name) ?? []), ...tags]),
  ];
  const close = (run: () => void) => () => {
    props.onClose();
    run();
  };

  // Pa3 13.01 keeps the single-file menu short. Native sharing, links and
  // downloads stay available together without changing bulk or desktop actions.
  const groupSharing = phone && isFile && !many;
  const shareLink = isFile && (
    <MenuItem onClick={close(() => props.onShare(entry))}>
      <Share2Icon />
      <MenuItemLabel>{groupSharing ? gt`Create link` : gt`Share…`}</MenuItemLabel>
    </MenuItem>
  );
  const nativeShare = isFile && window.__pacExportFile && (
    <MenuItem onClick={close(() => props.onOpenInNewTab(entry, null))}>
      <ShareIcon />
      <MenuItemLabel>{gt`Share using iOS…`}</MenuItemLabel>
    </MenuItem>
  );
  const exportActions = entry && (
    <>
      <MenuItem onClick={close(() => props.onDownload(targets))}>
        <DownloadIcon />
        <MenuItemLabel>
          {many
            ? gt`Download ${{ count: targets.length }} items`
            : entry.type === "dir"
              ? gt`Download as .tar`
              : window.__pacExportFile
                ? gt`Save to Files`
                : gt({ context: "verb: save the file to this device" })`Download`}
        </MenuItemLabel>
      </MenuItem>
      {canSendToBot ? (
        <MenuItem onClick={close(() => props.onSendToBot?.(targets))}>
          <BotIcon />
          <MenuItemLabel>{gt`Send to bot…`}</MenuItemLabel>
        </MenuItem>
      ) : null}
    </>
  );

  return (
    <Menu
      open={props.target !== null}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      {props.target && entry ? (
        <MenuPopup
          anchor={pointAnchor(props.target.point)}
          data-pac-files-menu="context"
          data-file-preview-menu={phone && !many ? "" : undefined}
          side="bottom"
          align="start"
          sideOffset={2}
          className="min-w-60"
          // Rename puts focus in the row; closing the menu must not take it back.
          finalFocus={false}
        >
          <FileMenuContents preview={phone && !many ? entry : null}>
            {!many ? (
              <>
                <MenuItem onClick={close(() => props.onOpen(entry))}>
                  <ExternalLinkIcon />
                  <MenuItemLabel>
                    <T>Open</T>
                  </MenuItemLabel>
                  <MenuShortcut>↵</MenuShortcut>
                </MenuItem>
                {phone && canPreview && (
                  <MenuItem onClick={close(() => props.onPreview(entry))}>
                    <EyeIcon />
                    <MenuItemLabel>{gt`Quick Look`}</MenuItemLabel>
                  </MenuItem>
                )}
                {!groupSharing && nativeShare}
                {isFile && (!window.__pacExportFile || apps.length > 0) ? (
                  <MenuItem
                    onClick={close(() => props.onOpenInNewTab(entry, apps[0]?.appId ?? null))}
                  >
                    <PanelTopIcon />
                    <MenuItemLabel>
                      <T>Open in new tab</T>
                    </MenuItemLabel>
                    <MenuShortcut>⌘↵</MenuShortcut>
                  </MenuItem>
                ) : null}
                {entry.type === "dir" && (
                  <MenuItem onClick={close(() => favorites.toggle(entry.path))}>
                    <StarIcon />
                    <MenuItemLabel>
                      {favorites.paths.includes(entry.path)
                        ? gt`Remove from favorites`
                        : gt`Add to favorites`}
                    </MenuItemLabel>
                  </MenuItem>
                )}
                <MenuItem onClick={close(() => props.onShowDetails(entry))}>
                  <InfoIcon />
                  <MenuItemLabel>{gt`Show details`}</MenuItemLabel>
                </MenuItem>
                {props.onReveal ? (
                  <MenuItem onClick={close(() => props.onReveal?.(entry))}>
                    <FolderSearchIcon />
                    <MenuItemLabel>
                      <T>Show in folder</T>
                    </MenuItemLabel>
                  </MenuItem>
                ) : null}
                {(!phone && canPreview) || apps.length > 0 ? (
                  <MenuSub>
                    <MenuSubTrigger>
                      <LayoutGridIcon />
                      <T>Open with</T>
                    </MenuSubTrigger>
                    <MenuSubPopup className="min-w-56">
                      {!phone && canPreview ? (
                        <MenuItem onClick={close(() => props.onPreview(entry))}>
                          <EyeIcon />
                          <MenuItemLabel>
                            <T>Preview in Pac</T>
                          </MenuItemLabel>
                        </MenuItem>
                      ) : null}
                      {apps.map((app) => (
                        <MenuItem
                          key={app.appId}
                          onClick={close(() => props.onOpenWith(entry, app.appId))}
                        >
                          <LayoutGridIcon />
                          <MenuItemLabel>{app.title}</MenuItemLabel>
                        </MenuItem>
                      ))}
                    </MenuSubPopup>
                  </MenuSub>
                ) : null}
              </>
            ) : null}
            {!groupSharing && exportActions}
            <MenuSeparator />
            {!many ? (
              <>
                <MenuItem onClick={close(() => props.onRename(entry))}>
                  <PencilIcon />
                  <MenuItemLabel>
                    <T>Rename</T>
                  </MenuItemLabel>
                  <MenuShortcut>F2</MenuShortcut>
                </MenuItem>
              </>
            ) : null}
            <MenuItem onClick={close(() => props.onMove(targets))}>
              <FolderInputIcon />
              <MenuItemLabel>{gt`Move to…`}</MenuItemLabel>
            </MenuItem>
            {!many ? (
              <>
                <MenuSub>
                  <MenuSubTrigger>
                    <TagIcon />
                    <T>Add tag</T>
                  </MenuSubTrigger>
                  <MenuSubPopup className="min-w-44">
                    {tagNames.map((tag) => (
                      <MenuCheckboxItem
                        key={tag}
                        checked={tags.includes(tag)}
                        onCheckedChange={(checked) =>
                          props.onTagsChange(
                            entry,
                            checked ? [...tags, tag] : tags.filter((other) => other !== tag),
                          )
                        }
                      >
                        <FileTagDot name={tag} />
                        {fileTagLabel(tag, gt)}
                      </MenuCheckboxItem>
                    ))}
                    {tagNames.length > 0 ? <MenuSeparator /> : null}
                    <MenuItem onClick={close(() => props.onNewTag(entry))}>
                      <MenuItemLabel>{gt`New tag…`}</MenuItemLabel>
                    </MenuItem>
                  </MenuSubPopup>
                </MenuSub>
                {groupSharing ? (
                  <MenuSub>
                    <MenuSubTrigger>
                      <Share2Icon />
                      <MenuItemLabel>{gt`Share…`}</MenuItemLabel>
                    </MenuSubTrigger>
                    <MenuSubPopup className="min-w-52" data-pac-file-sharing="">
                      {shareLink}
                      {nativeShare}
                      {exportActions}
                    </MenuSubPopup>
                  </MenuSub>
                ) : (
                  shareLink
                )}
                <MenuItem onClick={close(() => props.onCopyPath(entry))}>
                  <CopyIcon />
                  <MenuItemLabel>
                    <T>Copy path</T>
                  </MenuItemLabel>
                  <MenuShortcut>⌥⌘C</MenuShortcut>
                </MenuItem>
              </>
            ) : null}
            <MenuSeparator />
            <MenuItem variant="destructive" onClick={close(() => props.onTrash(targets))}>
              <Trash2Icon />
              <MenuItemLabel>
                {many ? gt`Move ${{ count: targets.length }} items to Trash` : gt`Move to Trash`}
              </MenuItemLabel>
              <MenuShortcut>⌘⌫</MenuShortcut>
            </MenuItem>
          </FileMenuContents>
        </MenuPopup>
      ) : null}
    </Menu>
  );
}

/** Right-click on the blank space of the listing: make a folder or upload into the place shown. */
export function FolderMenu(props: {
  readonly point: { readonly x: number; readonly y: number } | null;
  /** A folder is shown (not a view such as 最近): 新建文件夹 and 上传文件夹 are offered. */
  readonly inFolder: boolean;
  readonly uploadSources?: ReadonlyArray<PacFilesUploadSource>;
  readonly onClose: () => void;
  readonly onNewFolder: () => void;
  readonly onUploadFiles: () => void;
  readonly onUploadFolder: () => void;
  readonly onUploadFromSource?: (source: PacFilesUploadSource) => void;
}) {
  const gt = useGT();
  const sources = props.uploadSources ?? [];
  const close = (run: () => void) => () => {
    props.onClose();
    run();
  };
  return (
    <Menu
      open={props.point !== null}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      {props.point ? (
        <MenuPopup
          anchor={pointAnchor(props.point)}
          // On a phone a long-press menu is an action sheet above the tab bar (pacPhone.css).
          data-pac-files-menu="context"
          side="bottom"
          align="start"
          sideOffset={2}
          className="min-w-52"
          // New folder puts focus in its name; closing the menu must not take it back.
          finalFocus={false}
        >
          {props.inFolder ? (
            <>
              <MenuItem onClick={close(props.onNewFolder)}>
                <FolderPlusIcon />
                <MenuItemLabel>
                  <T>New folder</T>
                </MenuItemLabel>
              </MenuItem>
              <MenuSeparator />
            </>
          ) : null}
          <MenuItem onClick={close(props.onUploadFiles)}>
            <UploadIcon />
            <MenuItemLabel>
              {props.inFolder ? gt`Upload files…` : gt`Upload to Documents`}
            </MenuItemLabel>
          </MenuItem>
          {props.inFolder ? (
            <MenuItem onClick={close(props.onUploadFolder)}>
              <FolderUpIcon />
              <MenuItemLabel>{gt`Upload folder…`}</MenuItemLabel>
            </MenuItem>
          ) : null}
          {sources.length > 0 && props.onUploadFromSource ? (
            <>
              <MenuSeparator />
              <MenuGroup>
                <MenuGroupLabel>
                  <T context="attach menu heading: which computer the file comes from">
                    Upload from
                  </T>
                </MenuGroupLabel>
                {sources.map((source) => (
                  <MenuItem
                    key={source.key}
                    onClick={close(() => props.onUploadFromSource?.(source))}
                  >
                    <PacPlaceIcon
                      kind={source.kind === "computer" ? "cloud" : "device"}
                      os={source.os}
                      className="size-4"
                    />
                    <MenuItemLabel>{source.name}</MenuItemLabel>
                  </MenuItem>
                ))}
              </MenuGroup>
            </>
          ) : null}
        </MenuPopup>
      ) : null}
    </Menu>
  );
}
