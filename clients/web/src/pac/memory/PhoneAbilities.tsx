import { useGT } from "gt-react";
import {
  ActivityIcon,
  ChevronRightIcon,
  PlugIcon,
  PuzzleIcon,
  SquareTerminalIcon,
  StoreIcon,
  WandIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { usePacComputer } from "../usePacApi";
import type { useInstalled } from "./InstalledExtensions";
import { PhoneMemoryChrome } from "./PhoneMemoryChrome";
import type { MemoryView } from "./memoryNav.logic";
import { useOpenMemoryView } from "./useMemoryNav";
import "./phoneExtensions.css";

export function PhoneAbilities({
  view,
  rest,
  installed,
  children,
}: {
  view: MemoryView;
  rest: string;
  installed: ReturnType<typeof useInstalled>;
  children: ReactNode;
}) {
  const gt = useGT();
  const { computer } = usePacComputer();
  const open = useOpenMemoryView();
  const tools = [
    { id: "connectors", label: gt`Connectors`, kind: "mcp", Icon: PlugIcon },
    { id: "skills", label: gt`Skills`, kind: "skill", Icon: WandIcon },
    { id: "cli", label: gt`CLI tools`, kind: "cli", Icon: SquareTerminalIcon },
    { id: "plugins", label: gt`Manage plugins`, kind: "plugin", Icon: PuzzleIcon },
  ] as const;
  const more = [
    { id: "activity", label: gt`Activity`, Icon: ActivityIcon },
    { id: "discover", label: gt`Market`, Icon: StoreIcon },
  ] as const;
  const subview = tools.find((tool) => tool.id === view);
  if (subview && view !== "plugins")
    return (
      <PhoneMemoryChrome
        page={subview.id}
        title={subview.label}
        grouped={subview.id !== "connectors"}
      >
        {children}
      </PhoneMemoryChrome>
    );
  if (view !== "extensions") return children;
  if (rest !== "manage")
    return (
      <PhoneMemoryChrome page="extensions" title={gt`Plugins`}>
        {children}
      </PhoneMemoryChrome>
    );
  const resources = {
    mcp: installed.data.servers,
    skill: installed.data.skills,
    cli: installed.data.cli,
    plugin: installed.data.plugins,
  };
  return (
    <PhoneMemoryChrome page="extensions/manage" title={gt`Manage`} standalone grouped>
      <p data-aios-caption="">{computer?.label}</p>
      <div data-aios-list="manage">
        {tools.map(({ id, kind, label, Icon }) => {
          const resource = resources[kind];
          const count = installed.entries.filter((entry) => entry.kind === kind).length;
          return (
            <button type="button" key={id} onClick={() => open(id)}>
              <span data-aios-symbol={kind}>
                <Icon />
              </span>
              <span className="flex-1 text-left">{label}</span>
              <span className="text-sm text-muted-foreground">
                {resource.error
                  ? "–"
                  : resource.loading && !resource.data
                    ? "…"
                    : gt`${{ count }} items`}
              </span>
              <ChevronRightIcon />
            </button>
          );
        })}
      </div>
      <p data-aios-caption="">{gt`Manage plugins in the corresponding Agent, then refresh the list.`}</p>
      <div data-aios-list="">
        {more.map(({ id, label, Icon }) => (
          <button type="button" key={id} onClick={() => open(id)}>
            <span data-aios-symbol={id}>
              <Icon />
            </span>
            <span className="flex-1 text-left">{label}</span>
            <ChevronRightIcon />
          </button>
        ))}
      </div>
    </PhoneMemoryChrome>
  );
}
