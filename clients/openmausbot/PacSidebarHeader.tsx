import { PanelLeft, Search } from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { t } from "@/lib/i18n";

// Only a PAC shell that understands the embedded switch supplies the translated Chats label.
export const pacChats =
  typeof window !== "undefined" && window.parent !== window
    ? new URLSearchParams(window.location.search).get("pacChats")
    : null;

function tellShell(type: "sidebar-mounted" | "sidebar-unmounted" | "open-chats") {
  window.parent.postMessage({ source: "pac-omb", type }, "*");
}

export function PacSidebarHeader(props: {
  tools: ReactNode;
  add: ReactNode;
  search: ReactNode;
  onSearch: () => void;
  onCollapse: () => void;
}) {
  useEffect(() => {
    tellShell("sidebar-mounted");
    return () => tellShell("sidebar-unmounted");
  }, []);

  const search = t("sidebar.searchAria");
  const collapse = t("shortcuts.toggle-sidebar");
  const openChats = () => tellShell("open-chats");
  return (
    <header data-pac-sidebar-header="">
      <div className="pac-sidebar-title">
        <h1>{pacChats}</h1>
        {props.tools}
        <button
          type="button"
          className="pac-sidebar-action"
          aria-label={search}
          aria-expanded={Boolean(props.search)}
          onClick={props.onSearch}
        >
          <Search size={16} />
          <span aria-hidden="true" data-pac-action-hint="">
            {search}
          </span>
        </button>
        <button
          type="button"
          className="pac-sidebar-action"
          aria-label={collapse}
          onClick={props.onCollapse}
        >
          <PanelLeft size={16} />
          <span aria-hidden="true" data-pac-action-hint="">
            {collapse}
          </span>
        </button>
      </div>
      <div className="pac-sidebar-controls">
        <div
          role="radiogroup"
          aria-label={pacChats ?? undefined}
          className="pac-chat-switch"
          onKeyDown={(event) => {
            if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home"].includes(event.key)) {
              event.preventDefault();
              openChats();
            }
          }}
        >
          <button type="button" role="radio" aria-checked={false} tabIndex={-1} onClick={openChats}>
            {pacChats}
          </button>
          <button type="button" role="radio" aria-checked={true}>
            BOTS
          </button>
        </div>
        <div data-sidebar-top-buttons="" className="pac-sidebar-add">
          {props.add}
        </div>
      </div>
      {props.search}
    </header>
  );
}
