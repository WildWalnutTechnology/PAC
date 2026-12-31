import { pacLabel } from "./PacLabels";
// The pieces of PAC's own frame that sit inside the Bot app: the 对话 / BOTS switch at the top of
// the roster, and the two PAC panels (memory, the Bot's computer) beside the app's own panel tabs.
// The PAC App draws those panels; here are only their buttons. `apply-paper.mjs` mounts them.
import { PanelRight } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { pacAvatarSpec, pacCharacter } from "@/components/PacAvatar";
import { useModalDialog } from "@/hooks/use-modal-dialog";
import { groupDisplayName } from "@/lib/group-name";
import { userSectionId } from "@/lib/sidebar-layout";
import { t } from "@/lib/i18n";

type Pane = "memory" | "computer";

// The PAC App serves this app's scripts from its own copy (another origin than this page), and a
// browser starts no Worker from another origin: such a script starts inside a same-origin blob.
if (typeof window !== "undefined" && typeof window.Worker === "function") {
  const NativeWorker = window.Worker;
  window.Worker = class extends NativeWorker {
    constructor(url: string | URL, options?: WorkerOptions) {
      const href = new URL(String(url), location.href);
      if (
        href.origin === location.origin ||
        href.protocol === "blob:" ||
        href.protocol === "data:"
      ) {
        super(url, options);
        return;
      }
      const start =
        options?.type === "module"
          ? `import ${JSON.stringify(href.href)};`
          : `importScripts(${JSON.stringify(href.href)});`;
      super(URL.createObjectURL(new Blob([start], { type: "text/javascript" })), options);
    }
  };
}

const hasPage = typeof window !== "undefined" && typeof document !== "undefined";
/** This page is the Bot app inside a PAC App window. */
export const pacEmbedded = hasPage && window.parent !== window;
export const pacPhone = false;

export const pacTell = (message: Record<string, unknown>) => {
  if (pacEmbedded) window.parent.postMessage({ source: "pac-omb", ...message }, "*");
};

export const pacPanelLabels = () => ({
  details: t("botPanel.threads.title"),
  library: t("botPanel.library.files"),
  routines: t("computer.routines.schedules"),
  memory: t("memory.title"),
  computer: t("botPanel.tab.computer"),
});

/** What the PAC App says to this page: which of its panels is open, and when to open the app's own. */
function usePacMessage(handle: (data: { type?: unknown; value?: unknown; tab?: unknown }) => void) {
  useEffect(() => {
    const listen = (event: MessageEvent) => {
      if (event.source !== window.parent || event.data?.source !== "pac") return;
      handle(event.data);
    };
    window.addEventListener("message", listen);
    return () => window.removeEventListener("message", listen);
  }, [handle]);
}

let openPane: Pane | null = null;
const paneWatchers = new Set<() => void>();
if (hasPage) {
  window.addEventListener("message", (event) => {
    if (
      event.source !== window.parent ||
      event.data?.source !== "pac" ||
      event.data.type !== "pane"
    )
      return;
    openPane =
      event.data.value === "memory" || event.data.value === "computer" ? event.data.value : null;
    for (const watch of paneWatchers) watch();
  });
}

function subscribePane(listener: () => void) {
  paneWatchers.add(listener);
  return () => void paneWatchers.delete(listener);
}

export function usePacPane() {
  // A panel can only open after the native host sends a message to the frame.
  return useSyncExternalStore(
    subscribePane,
    () => openPane,
    () => null,
  );
}

/** PAC's way between its plain chats and the Bots, where the PAC App keeps it on its other pages. */
const tellSections = () =>
  pacTell({
    // The PAC App repeats the Bot panel's own tabs on its panels, in this app's words.
    type: "sections",
    threadLinks: true,
    shown: true,
    tabs: pacPanelLabels(),
  });

export function PacSections() {
  useEffect(() => {
    tellSections();
    // With PAC's sidebar the switch lives there, so a narrow window folding this one away changes nothing.
    return () => {
      if (!pacRoster) pacTell({ type: "sections", shown: false });
    };
  }, []);
  const chats = pacLabel("Explore");
  return (
    <div role="radiogroup" aria-label={chats} data-pac-sections="">
      <button
        type="button"
        role="radio"
        aria-checked="false"
        onClick={() => pacTell({ type: "section", value: "plain" })}
      >
        {chats}
      </button>
      <button type="button" role="radio" aria-checked="true">
        BOTS
      </button>
    </div>
  );
}

// The same frame can be parked, reopened in BOTS, or moved into a project.
if (pacEmbedded) {
  window.addEventListener("message", (event) => {
    if (
      event.source !== window.parent ||
      event.data?.source !== "pac" ||
      event.data.type !== "supervisor-bar"
    )
      return;
    document.documentElement.toggleAttribute("data-pac-supervisor", event.data.value === true);
    window.dispatchEvent(new Event("pac-supervisor-bar"));
  });
}

/** The last button of the chat header: opens and closes the panel about the Bot, PAC's tabs included. */
export function PacPanelToggle({
  open,
  setOpen,
}: {
  open: boolean;
  setOpen: (open: boolean) => void;
}) {
  const pane = usePacPane();
  const shown = open || pane !== null;
  const toggle = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const actions = toggle.current?.closest<HTMLElement>("[data-chathead-controls]");
    if (!pacEmbedded || !actions) return;
    const report = () => {
      if (document.documentElement.hasAttribute("data-pac-supervisor")) {
        pacTell({ type: "supervisor-bar", width: actions.getBoundingClientRect().width });
      }
    };
    const observer = new ResizeObserver(report);
    observer.observe(actions);
    window.addEventListener("pac-supervisor-bar", report);
    return () => {
      observer.disconnect();
      window.removeEventListener("pac-supervisor-bar", report);
      if (document.documentElement.hasAttribute("data-pac-supervisor"))
        pacTell({ type: "supervisor-bar", width: 0 });
    };
  }, []);
  const label = pacLabel("Bot panel");
  return (
    <button
      type="button"
      ref={toggle}
      data-pac-panel-toggle=""
      aria-pressed={shown}
      aria-label={label}
      onClick={() => {
        if (pane) pacTell({ type: "close" });
        setOpen(!shown);
      }}
    >
      <PanelRight size={16} aria-hidden="true" />
    </button>
  );
}

/** Keep one header in the frame. PAC covers only the scroll area below it. */
export function usePacPanelBody(body: React.RefObject<HTMLDivElement | null>) {
  useLayoutEffect(() => {
    const element = body.current;
    if (!element || !pacEmbedded) return;
    const report = () => {
      const { top, width } = element.getBoundingClientRect();
      pacTell({ type: "panel-body", top, width, resizable: pacRoster });
    };
    const resize = (event: MessageEvent) => {
      if (
        !pacRoster ||
        event.source !== window.parent ||
        event.data?.source !== "pac" ||
        event.data.type !== "panel-width"
      )
        return;
      const width = event.data.width;
      if (Number.isFinite(width) && width >= 240 && width <= window.innerWidth) {
        element.closest("aside")?.style.setProperty("--pac-bot-width", width + "px");
      }
    };
    window.addEventListener("message", resize);
    const observer = new ResizeObserver(report);
    observer.observe(element);
    report();
    return () => {
      observer.disconnect();
      window.removeEventListener("message", resize);
      pacTell({ type: "panel-body" });
    };
  }, [body]);
}

/** Address the store directly so a requested tab also works before the lazy panel has mounted. */
export function usePacPanel(
  open: boolean,
  section: string,
  dispatch: (action: {
    type: "toggleSettings";
    open: boolean;
    section?: "history" | "library" | "routines";
  }) => void,
) {
  useEffect(() => pacTell({ type: "panel", open }), [open]);
  const requested = useRef(false);
  useEffect(() => {
    if (!open) {
      requested.current = false;
      return;
    }
    // The host may still be opening the previous tab when the user picks Files.
    // Send the close in order even before the host has reported that pane.
    const native = section === "access" || section === "memory";
    if (native) pacTell({ type: section === "access" ? "computer" : "memory" });
    else if (requested.current || openPane) pacTell({ type: "close" });
    requested.current = native;
  }, [open, section]);
  const [handle] = useState(() => (data: { type?: unknown; value?: unknown; tab?: unknown }) => {
    if (data.type !== "panel") return;
    dispatch({
      type: "toggleSettings",
      open: data.value !== false,
      ...(data.tab === "library"
        ? { section: "library" }
        : data.tab === "details"
          ? { section: "history" }
          : data.tab === "routines"
            ? { section: "routines" }
            : {}),
    });
  });
  usePacMessage(handle);
}

// In a PAC App window PAC's own sidebar lists the Bots (`pacRoster` in the address), so this
// app's roster folds away and reports its list to PAC instead. The address keeps the flag
// only until the app rewrites it, so the tab remembers it.
export const pacRoster =
  !pacPhone &&
  hasPage &&
  (() => {
    try {
      if (new URLSearchParams(location.search).has("pacRoster"))
        sessionStorage.setItem("pacRoster", "1");
      return sessionStorage.getItem("pacRoster") === "1";
    } catch {
      return new URLSearchParams(location.search).has("pacRoster");
    }
  })();
/** This PAC App types names in its own list. Older ones get a dialog in this page. */
let listNames = false;
/** What PAC's list does next. Sent once the menu is gone, so the menu can't take the focus back. */
let picked: Record<string, string> | null = null;

// Keep the conversation in its normal column while the menu extends over the roster.
export function pacMenuInset(inset: number, names: boolean) {
  listNames = names;
  picked = null;
  const html = document.documentElement;
  if (Number.isFinite(inset) && inset > 0) {
    html.style.setProperty("--pac-menu-inset", inset + "px");
    html.dataset.pacRosterMenu = "";
  }
  const observer = new MutationObserver(check);
  // React can commit the portal after the first animation frame. An empty document
  // before that commit is not a dismissal. Bound the wait for a removed roster item.
  let appeared = false;
  const timeout = window.setTimeout(close, 1500);
  function check() {
    if (document.querySelector("[data-bot-menu], [data-room-menu], [data-placed-menu]")) {
      appeared = true;
      window.clearTimeout(timeout);
    } else if (appeared) close();
  }
  function close() {
    window.clearTimeout(timeout);
    observer.disconnect();
    delete html.dataset.pacRosterMenu;
    html.style.removeProperty("--pac-menu-inset");
    pacTell({ type: "roster-menu-closed" });
    if (picked) pacTell({ type: "roster-pick", ...picked });
    picked = null;
  }
  observer.observe(document.body, { childList: true });
}

/** The menu put a Bot in a department that exists: PAC's list shows it there. */
export function pacJoined(id: string, name: string) {
  if (listNames) picked = { pick: "department", id, name };
}

type NamePick = "rename" | "new-department";

/** Names typed in PAC's list are saved here, where the permissions and error notices are. */
export function usePacNames(actions: {
  renameBot: (id: string, name: string) => void;
  addDepartment: (botId: string, name: string) => void;
  renameDepartment: (name: string, to: string) => void;
  deleteDepartment: (name: string) => void;
}) {
  const request = useRef<{ pick: NamePick; id: string } | null>(null);
  const latest = useRef(actions);
  useLayoutEffect(() => {
    latest.current = actions;
  });
  const [receive] = useState(() => (data: Record<string, unknown>) => {
    const { type, id, name, to } = data;
    if (!pacEmbedded || !pacRoster || typeof name !== "string" || !name.trim()) return;
    if (type === "rename-department" && typeof to === "string" && to.trim()) {
      latest.current.renameDepartment(name, to);
    } else if (type === "delete-department") {
      window.focus();
      latest.current.deleteDepartment(name);
    } else if (typeof id === "string" && request.current?.id === id) {
      const { pick } = request.current;
      if (type === "rename-bot" && pick === "rename") {
        request.current = null;
        latest.current.renameBot(id, name);
      } else if (type === "add-department" && pick === "new-department") {
        request.current = null;
        latest.current.addDepartment(id, name);
      }
    }
  });
  usePacMessage(receive);
  const [asking, setAsking] = useState<{ pick: NamePick; id: string; name: string } | null>(null);
  return {
    pick: (pick: NamePick, id: string, name = "") => {
      if (listNames) {
        request.current = { pick, id };
        picked = { pick, id };
      } else {
        // The closing menu hands the focus back first.
        window.setTimeout(() => setAsking({ pick, id, name }));
      }
    },
    dialog: asking && (
      <PacNameDialog
        rename={asking.pick === "rename"}
        name={asking.name}
        onClose={() => setAsking(null)}
        onSave={(name) => {
          if (asking.pick === "rename") actions.renameBot(asking.id, name);
          else actions.addDepartment(asking.id, name);
        }}
      />
    ),
  };
}

function PacNameDialog({
  rename,
  name,
  onSave,
  onClose,
}: {
  rename: boolean;
  name: string;
  onSave: (name: string) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLFormElement>(null);
  const [draft, setDraft] = useState(name);
  useModalDialog(dialog, onClose);
  const title = t(rename ? "sidebar.bot.rename" : "sidebar.addDepartment");
  return (
    <div
      className="ui-scrim fixed inset-0 z-50 flex items-center justify-center p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <form
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className="ui-modal w-full max-w-[380px] p-5 text-ink outline-none"
        onSubmit={(event) => {
          event.preventDefault();
          onClose();
          if (draft.trim() && draft.trim() !== name) onSave(draft.trim());
        }}
      >
        <h2 className="mb-3 text-[17px] font-semibold">{title}</h2>
        <input
          autoFocus
          value={draft}
          maxLength={rename ? 100 : 60}
          aria-label={t(rename ? "rename.aria" : "team.name")}
          placeholder={rename ? undefined : t("team.name")}
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => setDraft(event.target.value)}
          className="w-full rounded-lg border border-hairline/50 bg-inset px-3 py-2 text-[14px] text-ink"
        />
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="ui-button ui-button-md rounded-full px-4"
          >
            {t("common.cancel")}
          </button>
          <button
            type="submit"
            disabled={!draft.trim()}
            className="ui-button ui-button-md ui-button-primary rounded-full px-4"
          >
            {t("common.save")}
          </button>
        </div>
      </form>
    </div>
  );
}

let opening = 0;
let createWatchers = 0;
let createPending = false;
if (hasPage) {
  else if (pacRoster) document.documentElement.dataset.pacRoster = "";
  // PAC chooses the simple layout. Its popup about the choice would only be in the way.
  try {
    localStorage.setItem("omb-simple-mode-prompt", "1");
  } catch {
    /* asks again next time */
  }
  window.addEventListener("message", (event) => {
    if (event.source !== window.parent || event.data?.source !== "pac") return;
    const { type, id } = event.data as { type?: unknown; id?: unknown };
    if (type === "dismiss-roster-menu")
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    if (!pacPhone && type === "open" && typeof id === "string") {
      // PAC's list shows before this page has drawn its rows: wait for the row, up to 15 s.
      const escaped = CSS.escape(id);
      const wanted = ++opening;
      const tryOpen = (left: number) => {
        if (wanted !== opening) return;
        const row = document.querySelector<HTMLElement>(
          `[data-sidebar-bot-row="${escaped}"], [data-sidebar-group-row="${escaped}"]`,
        );
        if (row) row.click();
        else if (left > 0) window.setTimeout(() => tryOpen(left - 1), 150);
      };
      tryOpen(100);
    }
    // The sidebar needs no workspace adoption callback. Let the store own
    // duplicate suppression, cancellation and visible creation errors.
    if (type === "sidebar-new-bot") sidebarNewBot?.({});
    // PAC may ask before the roster is drawn: it opens the panel once it is.
    if (type === "create") {
      if (createWatchers) window.dispatchEvent(new Event("pac-omb-create"));
      else createPending = true;
    }
    const { request } = event.data as { request?: unknown };
    if (type === "new-bot" && typeof request === "string" && request) {
      if (newBotRunner) newBotRunner(request);
      else newBotPending = request;
    }
  });
}

type NewBotDone = Partial<{
  onCreated: (bot: { id: string }) => void;
  onError: (message: string) => void;
}>;
let sidebarNewBot: ((done: NewBotDone) => void) | undefined;
let newBotRunner: ((request: string) => void) | null = null;
let newBotPending: string | null = null;

/**
 * PAC's other "New bot" entries (Space, a workspace's +) run this app's own New bot, the
 * same one as the roster's New chat panel, and learn which Bot it made. Mounted in the roster;
 * `newBot` is absent for someone who can't make a bot here.
 */
export function usePacNewBot(newBot: ((done: NewBotDone) => void) | undefined) {
  useLayoutEffect(() => {
    const changed = Boolean(sidebarNewBot) !== Boolean(newBot);
    sidebarNewBot = newBot;
    if (changed) window.dispatchEvent(new Event("pac-bot-permission"));
  });
  useLayoutEffect(
    () => () => {
      sidebarNewBot = undefined;
      window.dispatchEvent(new Event("pac-bot-permission"));
    },
    [],
  );
  useEffect(() => {
    const run = (request: string) => {
      const make = sidebarNewBot;
      if (!make) return pacTell({ type: "bot-create-failed", request, message: "" });
      make({
        onCreated: (bot) => pacTell({ type: "bot-created", request, id: bot.id }),
        onError: (message) => pacTell({ type: "bot-create-failed", request, message }),
      });
    };
    newBotRunner = run;
    if (newBotPending) {
      const request = newBotPending;
      newBotPending = null;
      run(request);
    }
    return () => {
      if (newBotRunner === run) newBotRunner = null;
    };
  }, []);
}

/** PAC's "+" opens the roster's own New chat panel. Mounted in the roster. */
export function usePacCreate(setOpen: (open: boolean) => void) {
  useEffect(() => {
    const open = () => setOpen(true);
    window.addEventListener("pac-omb-create", open);
    createWatchers += 1;
    if (createPending) {
      createPending = false;
      open();
    }
    return () => {
      createWatchers -= 1;
      window.removeEventListener("pac-omb-create", open);
    };
  }, [setOpen]);
}

type RosterBot = {
  id: string;
  threadId?: string;
  name: string;
  section?: string;
  unread?: boolean;
  busy?: boolean;
  chiefOfStaff?: boolean;
  title?: string;
  hidden?: boolean;
  mascotBody?: string | null;
  mascotMaterial?: string | null;
  mascotBodyColor?: string | null;
  color?: string;
};
type RosterGroup = {
  section?: string;
  dm?: boolean;
  memberIds: readonly string[];
  id: string;
  name: string;
  defaultKind?: "team" | "department";
  unread?: boolean;
  busyBotId?: string | null;
  working?: boolean;
};

/** Reports the roster as drawn, in its order, with each Bot's PAC character, whenever it changes. */
export function usePacRoster(
  bots: readonly RosterBot[],
  groups: readonly RosterGroup[],
  selected: string | null | undefined,
  hydrated: boolean,
  dispatch: (action: { type: "select"; id: string }) => void,
) {
  useEffect(() => {
    if (pacRoster) tellSections();
  }, []);
  // Cancel a pending report of the previous selection before the new conversation paints.
  useLayoutEffect(() => {
    if (!pacRoster || !hydrated) return;
    let last = "";
    const report = () => {
      // The extra menu width may switch the hidden roster to its desktop order.
      // Keep the clicked row under the pointer until the chat has its original width.
      if (document.documentElement.hasAttribute("data-pac-roster-menu")) return;
      const byId = new Map(bots.map((bot) => [bot.id, bot]));
      const seen = new Set<string>();
      const items: Record<string, unknown>[] = [];
      const departments = Array.from(
        document.querySelectorAll<HTMLElement>("aside[data-look='sidebar'] [data-pac-department]"),
        (heading) => heading.dataset.pacDepartment!,
      );
      const rows = document.querySelectorAll<HTMLElement>(
        "aside[data-look='sidebar'] [data-sidebar-bot-row], aside[data-look='sidebar'] [data-sidebar-group-row]",
      );
      for (const row of rows) {
        const botId = row.dataset.sidebarBotRow,
          groupId = row.dataset.sidebarGroupRow;
        const id = botId ?? groupId;
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const preview = row.querySelector("[data-pac-preview]")?.textContent?.trim().slice(0, 160);
        const heading = row.closest<HTMLElement>("[data-pac-roster-label]")?.dataset;
        const bot = botId ? byId.get(botId) : undefined;
        const group = groupId ? groups.find((candidate) => candidate.id === groupId) : undefined;
        if (bot) {
          const mascot = row.querySelector<HTMLElement>("[data-pac-character]");
          items.push({
            id,
            section: bot.section || heading?.pacRosterLabel,
            sectionId: bot.section ? userSectionId(bot.section) : heading?.sidebarSectionId,
            preview:
              preview ||
              bot.title?.slice(0, 160) ||
              (bot.chiefOfStaff ? t("sidebar.bot.chiefOfStaff") : undefined),
            kind: "bot",
            threadId: bot.id === selected ? bot.threadId : undefined,
            name: bot.name,
            pose: mascot?.querySelector<HTMLElement>(
              ".pac-cast[data-pose], .pac-portrait[data-pose]",
            )?.dataset.pose,
            poseThreadId: mascot?.dataset.pacThread,
            busy: Boolean(bot.busy),
            unread: Boolean(bot.unread),
            chief: Boolean(bot.chiefOfStaff),
            character: mascot?.dataset.pacCharacter ?? pacCharacter(bot),
            avatar: pacAvatarSpec(bot),
          });
        } else if (group)
          items.push({
            id,
            section: heading?.pacRosterLabel,
            sectionId: heading?.sidebarSectionId,
            preview,
            kind: "group",
            name: groupDisplayName(group),
            members: group.memberIds.slice(0, 3).flatMap((botId) => {
              const member = byId.get(botId);
              return member ? [{ botId, name: member.name, avatar: pacAvatarSpec(member) }] : [];
            }),
            busy: Boolean(group.busyBotId || group.working),
            unread: Boolean(group.unread),
          });
      }
      // A narrow window folds the roster into a drawer that draws no rows: list the Bots as stored.
      if (!rows.length)
        for (const bot of bots)
          if (!bot.hidden)
            items.push({
              id: bot.id,
              threadId: bot.id === selected ? bot.threadId : undefined,
              section: bot.section,
              sectionId: bot.section ? userSectionId(bot.section) : undefined,
              kind: "bot",
              name: bot.name,
              busy: Boolean(bot.busy),
              unread: Boolean(bot.unread),
              chief: Boolean(bot.chiefOfStaff),
              character: pacCharacter(bot),
              avatar: pacAvatarSpec(bot),
            });
      const message = JSON.stringify({
        items,
        departments,
        hydrated,
        menus: true,
        pointerMenus: true,
        newBot: true,
        canCreateBot: Boolean(sidebarNewBot),
        selected: selected || null,
      });
      if (message === last) return;
      last = message;
      pacTell({ type: "roster", ...JSON.parse(message) });
    };
    // A streaming reply changes the page many times a second. Look at most every 200 ms.
    let timer: number | null = null;
    const later = () => {
      timer ??= window.setTimeout(() => {
        timer = null;
        report();
      }, 200);
    };
    window.addEventListener("pac-bot-permission", report);
    window.addEventListener("pac-avatar-style", later);
    const frame = requestAnimationFrame(report);
    const observer = new MutationObserver(later);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        "data-pac-character",
        "data-pac-avatar",
        "data-pac-thread",
        "data-pose",
        "data-pac-roster-label",
        "data-pac-department",
        "data-sidebar-section-id",
      ],
    });
    return () => {
      window.removeEventListener("pac-bot-permission", report);
      window.removeEventListener("pac-avatar-style", later);
      cancelAnimationFrame(frame);
      if (timer !== null) window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [bots, groups, selected, hydrated]);
}
