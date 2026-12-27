import { useGT } from "gt-react";
import {
  ActivityIcon,
  BlocksIcon,
  BookOpenIcon,
  ChevronLeftIcon,
  CircleXIcon,
  EllipsisIcon,
  FileTextIcon,
  HistoryIcon,
  NetworkIcon,
  PanelLeftIcon,
  SearchIcon,
  Settings2Icon,
  StoreIcon,
} from "lucide-react";
import { type ReactNode, useRef } from "react";

import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { usePhonePageBack } from "../shell/PhoneNavigation";
import { PhoneDictation } from "../touch/PhoneDictation";
import { useTouchNavigation } from "../touch/navigation";
import { usePacComputer } from "../usePacApi";
import type { MemoryDestination } from "./memoryNav.logic";
import { useOpenMemoryView } from "./useMemoryNav";
import "./phoneMemory.css";

export type LibraryTab = "library" | "library/timeline" | "library/graph" | "instructions";
type AbilityTab = "extensions" | "discover" | "activity" | "extensions/manage";
const subviews = ["cli", "skills", "connectors", "plugins"] as const;
type Page = LibraryTab | AbilityTab | (typeof subviews)[number] | "detail" | "discover/repository";

export function PhoneAiosSearch({
  label,
  placeholder = label,
  value,
  onChange,
  maxLength,
}: {
  label: string;
  placeholder?: string;
  value: string;
  onChange: (value: string) => void;
  maxLength?: number;
}) {
  const gt = useGT();
  const input = useRef<HTMLInputElement>(null);
  return (
    <div data-aios-search="">
      <SearchIcon size={20} strokeWidth={1.7} aria-hidden />
      <input
        type="search"
        ref={input}
        value={value}
        placeholder={placeholder}
        aria-label={label}
        enterKeyHint="search"
        maxLength={maxLength}
        onChange={(event) => onChange(event.target.value)}
      />
      {value ? (
        <button
          type="button"
          className="grid size-11 shrink-0 place-items-center"
          aria-label={gt`Clear search`}
          onClick={() => {
            onChange("");
            input.current?.focus();
          }}
        >
          <CircleXIcon size={19} strokeWidth={1.7} />
        </button>
      ) : (
        <PhoneDictation value={value} onText={onChange} />
      )}
    </div>
  );
}

function Actions({ memory }: { memory: boolean }) {
  const gt = useGT();
  const open = useOpenMemoryView();
  return (
    <Menu>
      <MenuTrigger data-pac-phone-circle="" aria-label={gt`More`}>
        <EllipsisIcon size={22} />
      </MenuTrigger>
      <MenuPopup align="end">
        {!memory && (
          <>
            <MenuItem onClick={() => open("connectors")}>{gt`Connectors`}</MenuItem>
            <MenuItem onClick={() => open("skills")}>{gt`Skills`}</MenuItem>
            <MenuItem onClick={() => open("cli")}>{gt`CLI tools`}</MenuItem>
            <MenuItem onClick={() => open("plugins")}>{gt`Manage plugins`}</MenuItem>
          </>
        )}
        <MenuItem onClick={() => open("library/settings")}>{gt`Memory settings`}</MenuItem>
      </MenuPopup>
    </Menu>
  );
}

export function PhoneMemoryChrome({
  page,
  title,
  children,
  actions,
  aside,
  back,
  scope,
  grouped,
  select,
  standalone = false,
}: {
  page: Page;
  title: string;
  children: ReactNode;
  actions?: ReactNode;
  aside?: ReactNode;
  back?: () => void;
  scope?: () => void;
  grouped?: boolean;
  select?: (id: LibraryTab) => void;
  standalone?: boolean;
}) {
  const gt = useGT();
  const { computer } = usePacComputer();
  const navigation = useTouchNavigation();
  const open = useOpenMemoryView();
  const library = [
    { id: "library", label: gt`Memory library`, Icon: BookOpenIcon },
    { id: "library/timeline", label: gt`Timeline`, Icon: HistoryIcon },
    { id: "library/graph", label: gt`Graph`, Icon: NetworkIcon },
    {
      id: "instructions",
      label: gt({ context: "AIOS memory tab" })`Instructions`,
      Icon: FileTextIcon,
    },
  ] as const;
  const abilities = [
    { id: "extensions", label: gt`Plugins`, Icon: BlocksIcon },
    { id: "discover", label: gt`Market`, Icon: StoreIcon },
    { id: "activity", label: gt`Activity`, Icon: ActivityIcon },
  ] as const;
  const memory = library.some((tab) => tab.id === page);
  const pushed =
    page === "detail" || page === "discover/repository" || subviews.some((view) => view === page);
  const goBack = back ?? (pushed ? () => open("extensions/manage") : navigation.home);
  usePhonePageBack(goBack);
  const heading = memory ? gt({ context: "AIOS saved memories" })`Memory` : gt`Capabilities`;
  const show = (id: MemoryDestination) => {
    if (
      select &&
      (id === "library" ||
        id === "library/timeline" ||
        id === "library/graph" ||
        id === "instructions")
    )
      select(id);
    else open(id);
  };
  const connection =
    (page === "library" || page === "extensions") && computer ? (
      <span data-aios-status={computer.status === "offline" ? "offline" : "online"}>
        <span className="truncate">
          {"AIOS"} · {computer.label}
        </span>
      </span>
    ) : null;
  return (
    <div
      data-aios-workspace=""
      data-pac-phone-aios={page}
      data-aios-grouped={grouped ? "" : undefined}
    >
      <header data-aios-toolbar="">
        {scope ? (
          <button
            type="button"
            data-pac-phone-circle=""
            onClick={scope}
            aria-label={gt`Memory scope`}
          >
            <PanelLeftIcon size={20} strokeWidth={1.7} />
          </button>
        ) : (
          <button type="button" data-pac-phone-circle="" onClick={goBack} aria-label={gt`Back`}>
            <ChevronLeftIcon size={21} />
          </button>
        )}
        {pushed ? (
          <div className="flex min-w-0 flex-col items-center truncate">
            <h1 className="max-w-full truncate">{title}</h1>
            {page !== "detail" && page !== "discover/repository" && (
              <p className="max-w-full truncate text-xs text-muted-foreground">{computer?.label}</p>
            )}
          </div>
        ) : (
          <nav aria-label="AIOS" data-aios-switch="">
            <button
              type="button"
              aria-current={memory ? "page" : undefined}
              onClick={() => show("library")}
            >{gt({ context: "AIOS saved memories" })`Memory`}</button>
            <button
              type="button"
              aria-current={!memory ? "page" : undefined}
              onClick={() => show("extensions")}
            >{gt`Capabilities`}</button>
          </nav>
        )}
        {actions ?? (!pushed ? <Actions memory={memory} /> : <span />)}
      </header>
      {!pushed && (
        <div data-aios-heading="">
          <h1>{title}</h1>
          {aside ?? connection}
        </div>
      )}
      <div
        tabIndex={standalone ? 0 : undefined}
        data-aios-content=""
        data-aios-scroll={standalone ? "" : undefined}
      >
        {children}
      </div>
      {!pushed && (
        <nav
          aria-label={heading}
          data-aios-bottom=""
          data-aios-kind={memory ? "library" : "abilities"}
        >
          <div data-pac-phone-capsule="">
            {(memory ? library : abilities).map(({ id, label, Icon }) => (
              <button
                type="button"
                key={id}
                aria-current={id === page ? "page" : undefined}
                onClick={() => show(id)}
              >
                <Icon size={22} strokeWidth={1.75} aria-hidden />
                <span className="truncate">{label}</span>
              </button>
            ))}
          </div>
          {!memory && (
            <button
              data-pac-phone-capsule=""
              type="button"
              aria-label={gt`Manage`}
              aria-current={page === "extensions/manage" ? "page" : undefined}
              onClick={() => open("extensions/manage")}
            >
              <Settings2Icon size={25} strokeWidth={1.75} />
            </button>
          )}
        </nav>
      )}
    </div>
  );
}
