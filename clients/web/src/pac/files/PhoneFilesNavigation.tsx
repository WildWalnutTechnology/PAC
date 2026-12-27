import type { FileRoot } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import {
  ChevronRightIcon,
  ClockIcon,
  CloudIcon,
  DownloadIcon,
  FileTextIcon,
  FolderGit2Icon,
  FolderIcon,
  LayoutGridIcon,
  MonitorIcon,
  SearchIcon,
  SmartphoneIcon,
  Trash2Icon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { pacHaptic } from "../shell/pacPhone";
import { usePacApi, usePacComputer } from "../usePacApi";
import { usePacComputerLinks, usePacWorkPlaces } from "../workspace/useComputerLink";
import { PhoneFilesHeader } from "./PhoneFilesHeader";
import { UploadPanel } from "./UploadPanel";
import { DEFAULT_FOLDER } from "./files.logic";
import { useRootLabel } from "./labels";
import { startUploads, uploadsFor } from "./uploads";
import { useFavoriteFolders } from "./useFavoriteFolders";

export function PhoneFilesTabs(props: {
  readonly place: string;
  readonly goTo: (path: string) => void;
  readonly search: () => void;
}) {
  const gt = useGT();
  const tabs = [
    { path: ":recent", label: gt`Recents`, icon: ClockIcon },
    { path: ":shares", label: gt({ context: "Files tab" })`Shared`, icon: UsersIcon },
    { path: ":browse", label: gt({ context: "Files tab" })`Browse`, icon: FolderIcon },
  ] as const;
  const active = props.place === ":recent" || props.place === ":shares" ? props.place : ":browse";
  return (
    <nav data-pac-files-tabs="" aria-label={gt`File places`}>
      <div data-pac-phone-capsule="">
        {tabs.map(({ path, label, icon: Icon }) => (
          <button
            type="button"
            key={path}
            aria-current={active === path ? "page" : undefined}
            onClick={() => {
              if (props.place === path) return;
              pacHaptic("selection");
              props.goTo(path);
            }}
          >
            <Icon size={24} strokeWidth={1.9} />
            <span className="max-w-full truncate">{label}</span>
          </button>
        ))}
      </div>
      <button
        type="button"
        data-pac-phone-capsule=""
        aria-label={gt`Search files…`}
        onClick={props.search}
      >
        <SearchIcon size={26} strokeWidth={2.2} />
      </button>
    </nav>
  );
}

function Place(props: {
  readonly current?: boolean;
  readonly icon: ReactNode;
  readonly label: string;
  readonly detail?: string | undefined;
  readonly open: () => void;
  readonly remove?: () => void;
}) {
  const gt = useGT();
  return (
    <div data-pac-files-place="">
      <button type="button" aria-current={props.current ? "page" : undefined} onClick={props.open}>
        <span aria-hidden>{props.icon}</span>
        <span className="min-w-0 flex-1 truncate text-left">{props.label}</span>
        {props.detail && (
          <span className="max-w-[48%] truncate text-sm text-muted-foreground">{props.detail}</span>
        )}
        {!props.remove && (
          <ChevronRightIcon size={17} className="shrink-0 text-muted-foreground/65" />
        )}
      </button>
      {props.remove && (
        <button
          type="button"
          aria-label={gt`Remove ${{ name: props.label }} from favorites`}
          onClick={props.remove}
        >
          <XIcon size={18} />
        </button>
      )}
    </div>
  );
}

export function PhoneFilesBrowse(props: {
  readonly companion?: boolean;
  readonly currentFolder?: string | undefined;
  readonly roots: ReadonlyArray<FileRoot>;
  readonly goTo: (path: string) => void;
  readonly onSearchInputMount?: (input: HTMLInputElement | null) => void;
  readonly onSearch?: (query: string) => void;
  readonly openFolder: (path: string, slug?: string) => void;
}) {
  const gt = useGT();
  const api = usePacApi();
  const { computer } = usePacComputer();
  const favorites = useFavoriteFolders();
  const places = usePacWorkPlaces(false, computer?.environmentId ?? null);
  const links = usePacComputerLinks();
  const rootLabel = useRootLabel();
  const [query, setQuery] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  const uploads = uploadsFor(computer?.environmentId ?? null);
  const shortcuts = [
    { id: "downloads", icon: DownloadIcon },
    { id: "documents", icon: FileTextIcon },
    { id: "desktop", icon: MonitorIcon },
  ] as const;
  const cloud = computer && links[computer.environmentId];
  return (
    <>
      <PhoneFilesHeader
        title={gt({ context: "Files tab" })`Browse`}
        {...(!props.companion && {
          search: {
            value: query,
            label: gt`Search files…`,
            onChange: setQuery,
            onInputMount: props.onSearchInputMount,
            onSubmit: (text) => {
              if (text.trim()) props.onSearch?.(text.trim());
            },
          },
        })}
        menuActions={[
          { label: gt`Everything`, run: () => props.goTo(":everything") },
          { label: gt`All tags`, run: () => props.goTo(":tags") },
          { label: gt({ context: "disk use" })`Disk`, run: () => props.goTo(":disk") },
        ]}
      />
      <section data-pac-files-places="">
        <h2>{gt`Locations`}</h2>
        {computer && (
          <Place
            icon={<CloudIcon />}
            current={props.currentFolder === ""}
            label={computer.label}
            open={() => props.openFolder("")}
          />
        )}
        {api && (
          <>
            <Place
              icon={<SmartphoneIcon />}
              label={window.__pacFormFactor === "phone" ? gt`On My iPhone` : gt`This device`}
              detail={gt`Upload to Documents`}
              open={() => picker.current?.click()}
            />
            <input
              hidden
              multiple
              ref={picker}
              type="file"
              onChange={(event) => {
                startUploads(uploads, api, [...(event.target.files ?? [])], DEFAULT_FOLDER);
                event.target.value = "";
              }}
            />
            <UploadPanel session={uploads} />
          </>
        )}
        {places.map(
          (place) =>
            place.kind === "device" && (
              <Place
                key={place.key}
                icon={<MonitorIcon />}
                label={place.device.name}
                detail={place.device.online === false ? gt`Offline` : undefined}
                open={() => props.openFolder("~", place.device.slug)}
              />
            ),
        )}
        <Place
          icon={<LayoutGridIcon />}
          label={gt`Applications`}
          open={() => props.goTo(":pac/apps")}
        />
        <Place
          icon={<Trash2Icon />}
          label={gt`Recently Deleted`}
          open={() => props.goTo(":trash")}
        />

        <h2>{gt({ context: "personal folders in the Files sidebar" })`Favorites`}</h2>
        {shortcuts.map(({ id, icon: Icon }) => {
          const root = props.roots.find((root) => root.id === id);
          const path = root?.path;
          return (
            root &&
            path &&
            !favorites.paths.includes(path) && (
              <Place
                key={id}
                icon={<Icon />}
                current={props.currentFolder === path}
                label={rootLabel(root)}
                open={() => props.openFolder(path)}
              />
            )
          );
        })}
        {favorites.paths.map((path) => (
          <Place
            key={path}
            icon={<FolderIcon />}
            current={props.currentFolder === path}
            label={path.split("/").at(-1) ?? path}
            open={() => props.openFolder(path)}
            remove={() => favorites.toggle(path)}
          />
        ))}
        <Place
          icon={<FolderGit2Icon />}
          label={gt`Projects`}
          open={() => props.goTo(":projects")}
        />
        {cloud?.devices.flatMap((device) =>
          device.projects.map((project) => (
            <Place
              key={device.slug + "/" + project.remotePath}
              icon={<FolderIcon />}
              label={project.name}
              detail={device.name}
              open={() => props.openFolder(project.remotePath, device.slug)}
            />
          )),
        )}
      </section>
    </>
  );
}
