import { pacLabel } from "./PacLabels";
import {
  ArrowLeft,
  Brain,
  ChevronRight,
  Folder,
  MessagesSquare,
  Monitor,
  Settings,
  SquarePen,
  Users,
  X,
} from "lucide-react";
import { Activity, useEffect, useLayoutEffect, useRef, useState } from "react";

import { BotAvatar } from "@/components/Avatar";
import { useChatMoreItems } from "@/components/ChatMoreMenu";
import { useCaptionChrome } from "@/components/DesktopCapabilities";
import { AvatarEditorCard } from "@/components/bot-panel/AvatarEditorCard";
import { ThreadsPage } from "@/components/bot-panel/Conversations";
import { PanelHero } from "@/components/bot-panel/PanelHero";
import { BOT_PANEL_ID, sidePanelCls, useSidePanelLeave } from "@/components/bot-panel/side-panel";
import { BotProfileAvatarCard } from "@/components/BotProfileAvatarCard";
import { ProposalStatus } from "@/components/bot-settings/ProposalStatus";
import { BOT_PROFILE_LIMITS } from "../../shared/bot-profile";
import type { BotPatch } from "@/components/bot-settings/useBotSettingsDerived";
import { edgeShown, readEdgePull } from "@/lib/edge-pull";
import { t } from "@/lib/i18n";
import { stateForBot } from "@/lib/mascot";
import type { Bot } from "@/state/store";
import { useStoreRef } from "@/state/store-ref";
import { useStoreDispatch, useStoreSelector } from "@/state/store-select";
import { PacBotFiles } from "./PacBotFiles";
import { closeTask, hasTaskDraft, PacBotRoutines, useTaskView } from "./PacBotRoutines";
import { PacTaskDelete, PacTaskPage, taskBack, taskTitle } from "./PacBotTasks";
import { pacPhone, pacPanelLabels, pacTell, usePacPane, usePacPanelBody } from "./PacChrome";

const sections = {
  activity: "overview",
  library: "library",
  details: "history",
  profile: "identity",
  routines: "routines",
  memory: "memory",
  computer: "access",
} as const;
type Page = keyof typeof sections;
const tabs = ["details", "library", "memory", "computer"] as const;

function PhoneBotInfo({
  bot,
  select,
  close,
}: {
  bot: Bot;
  select: (page: Page) => void;
  close: () => void;
}) {
  const dispatch = useStoreDispatch();
  const labels = pacPanelLabels();
  const { items } = useChatMoreItems(bot, true);
  const entries = [
    ["details", MessagesSquare],
    ["library", Folder],
    ["memory", Brain],
    ["computer", Monitor],
  ] as const;
  return (
    <div data-panel-tabpanel="activity" data-pac-phone-info="">
      <div className="pac-activity-card">
        <button
          type="button"
          className="pac-activity-row"
          onClick={() => {
            close();
            dispatch({ type: "newTask", botId: bot.id });
          }}
        >
          <SquarePen size={18} aria-hidden />
          {t("task.newShort")}
        </button>
        {entries.map(([page, Icon]) => (
          <button
            key={page}
            type="button"
            data-panel-entry={page}
            className="pac-activity-row"
            onClick={() => select(page)}
          >
            <Icon size={18} aria-hidden />
            <span className="min-w-0 flex-1 truncate">{labels[page]}</span>
            <ChevronRight size={16} aria-hidden className="text-ink-tertiary rtl:-scale-x-100" />
          </button>
        ))}
      </div>
      <PacBotRoutines bot={bot} onOpenRun={close} />
      <div className="pac-activity-card">
        {items.map((item) => (
          <button
            key={item.key}
            type="button"
            className="pac-activity-row disabled:opacity-45"
            disabled={item.disabled}
            onClick={() => {
              if (item.key === "find") close();
              item.onSelect();
            }}
          >
            {item.icon}
            {item.label}
          </button>
        ))}
        <button
          type="button"
          className="pac-activity-row"
          onClick={() => {
            close();
            window.dispatchEvent(new Event("pac-show-bots"));
          }}
        >
          <Users size={18} aria-hidden />
          {t("app.openBotList")}
        </button>
      </div>
    </div>
  );
}

function BotProfile({ bot, patch }: { bot: Bot; patch: (value: BotPatch) => void }) {
  const [editing, setEditing] = useState(false);
  const activeState = stateForBot(bot);
  return (
    <section className="pac-bot-identity">
      <button
        type="button"
        className="pac-profile-preview"
        aria-expanded={editing}
        onClick={() => setEditing(!editing)}
      >
        {!editing && (
          <span className="pac-profile-portrait">
            <BotAvatar bot={bot} state={activeState} size={88} motion="none" motionKey={0} />
          </span>
        )}
        <span className="flex items-center gap-1.5 text-[13px] font-medium">
          <SquarePen size={14} aria-hidden />
          {t("botPanel.avatar.edit")}
          <ChevronRight size={14} className={editing ? "rotate-90" : ""} aria-hidden />
        </span>
      </button>
      {editing && (
        <BotProfileAvatarCard
          bot={bot}
          activeState={activeState}
          mascotMotion={null}
          onPatch={patch}
        />
      )}
      <div className="pac-profile-fields">
        <label>
          {t("botSettings.identity.name")}
          <input
            maxLength={BOT_PROFILE_LIMITS.name}
            value={bot.name}
            onChange={(event) => patch({ name: event.currentTarget.value })}
          />
        </label>
        <label>
          {t("botSettings.identity.title")}
          <input
            maxLength={BOT_PROFILE_LIMITS.title}
            value={bot.title}
            placeholder={t("botSettings.identity.titlePlaceholder")}
            onChange={(event) => patch({ title: event.currentTarget.value })}
          />
        </label>
      </div>
      <ProposalStatus bot={bot} kind="chief" />
    </section>
  );
}

export function BotSettingsDialog({ bot, overlay = false }: { bot: Bot; overlay?: boolean }) {
  const dispatch = useStoreDispatch();
  const store = useStoreRef();
  const section = useStoreSelector((state) => state.botSettingsSection);
  const { dragProps } = useCaptionChrome();
  const panel = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const conversations = useRef<HTMLDivElement>(null);
  const previousTab = useRef<Page>(pacPhone ? "activity" : "details");
  const routinesRevealed = useRef(false);
  const [editor, setEditor] = useState<Page | null>(null);
  const pane = usePacPane();
  const asked = useTaskView(bot.id);
  // A form with unsaved changes waits while another part of the panel is on screen. Memory and the computer are
  // PAC's own panes: `pane` tells when they are, and the section can stay on them after they have gone.
  const [seenSection, setSeenSection] = useState(section);
  const [away, setAway] = useState(false);
  if (section !== seenSection) {
    setSeenSection(section);
    setAway(section === "identity" || section === "library");
  }
  const task = editor || pane || away ? null : asked;
  const page: Page =
    editor ??
    pane ??
    (task ? "routines" : null) ??
    (section === "identity"
      ? "profile"
      : section === "library"
        ? "library"
        : pacPhone && section === "routines"
          ? "routines"
          : pacPhone && section !== "history"
            ? "activity"
            : "details");
  const home = !task && (pacPhone ? page === "activity" : page !== "profile");
  const previousPage = useRef(page);
  const previousTask = useRef(task);
  const labels = {
    ...pacPanelLabels(),
    activity: bot.name,
    profile: t("botPanel.page.settings"),
  };
  const activeState = stateForBot(bot);
  const patch = (patch: BotPatch) => dispatch({ type: "updateBot", botId: bot.id, patch });
  const select = (next: Page) => {
    setEditor(null);
    if (next === "profile") previousTab.current = page;
    // A parked frame can keep its selected section while PAC has unmounted the native pane.
    if (sections[next] === section && next !== pane && (next === "computer" || next === "memory")) {
      pacTell({ type: next });
      return;
    }
    dispatch({ type: "toggleSettings", open: true, section: sections[next] });
  };
  const back = () =>
    task ? taskBack(task) : select(page === "profile" ? previousTab.current : "activity");
  const closeEditor = () => {
    // Native panels cover the iframe below the tabs, including the avatar popover.
    if (editor === "computer" || editor === "memory") pacTell({ type: editor });
    setEditor(null);
    panel.current?.querySelector<HTMLButtonElement>("[data-panel-avatar]")?.focus();
  };
  const close = () => dispatch({ type: "toggleSettings", open: false });
  // Beside the chat the panel stays. Over it, the opened conversation would be hidden.
  const openedRun = overlay || pacPhone ? close : undefined;
  useSidePanelLeave(panel);
  usePacPanelBody(body);

  // Long tab names can exceed the resized panel. Keep the selected tab and its
  // focus ring in view even when PAC opens a native pane or changes the width.
  useLayoutEffect(() => {
    if (pacPhone || !home) return;
    const tab = panel.current?.querySelector<HTMLElement>(`[data-panel-tab="${page}"]`);
    const list = tab?.parentElement;
    if (!tab || !list) return;
    const reveal = () => {
      if (list.scrollWidth > list.clientWidth) {
        tab.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    return () => observer.disconnect();
  }, [home, page]);

  useLayoutEffect(() => {
    if (pacPhone || page === "profile") body.current?.scrollTo(0, 0);
    if (section !== "routines") {
      routinesRevealed.current = false;
    } else if (!pacPhone && page === "details" && !routinesRevealed.current) {
      // Wait for the native pane to uncover the list. Late acknowledgements
      // for the same section must not scroll it a second time.
      conversations.current?.scrollTo(0, 0);
      routinesRevealed.current = true;
    }
    const from = previousPage.current;
    const fromTask = previousTask.current;
    previousPage.current = page;
    previousTask.current = task;
    let target: string;
    if (task !== fromTask) {
      body.current?.scrollTo(0, 0);
      // A new task starts in its title field.
      if (task?.page === "new") return;
      if (task) {
        target =
          fromTask?.page === "edit" && task.page === "detail"
            ? "[data-pac-task-edit]"
            : "[data-panel-back]";
      } else if (fromTask && fromTask.page !== "new") {
        target = `[data-pac-task="${CSS.escape(fromTask.id)}"]`;
      } else target = "[data-pac-task-new]";
    } else {
      if (from === page || (home && !pacPhone && from !== "profile")) return;
      target = home ? `[data-panel-entry="${from}"]` : "[data-panel-back]";
    }
    // The initiating button unmounts. Keep keyboard navigation (including Escape) in the panel.
    const button = panel.current?.querySelector<HTMLButtonElement>(target);
    (button ?? panel.current)?.focus({ preventScroll: true });
  }, [home, page, section, task]);

  // Each bot has a panel of its own. A form with unsaved changes waits for its bot, and closing the panel
  // discards only what was on screen.
  useEffect(
    () => () => {
      const kept = store.state().settingsOpen || !previousTask.current;
      if (!(kept && hasTaskDraft(bot.id))) closeTask(bot.id);
    },
    [store, bot.id],
  );

  // Going to another part of the panel, here or from PAC, leaves the task.
  useEffect(() => {
    if (["identity", "library", "memory", "access"].includes(section) && !hasTaskDraft(bot.id))
      closeTask(bot.id);
  }, [section, bot.id]);

  // The section is shared by all bots. Leaving a form that waited here leads to its list.
  useEffect(() => {
    if (hasTaskDraft(bot.id) && ["identity", "library"].includes(store.state().botSettingsSection))
      dispatch({ type: "toggleSettings", open: true, section: "routines" });
  }, [store, dispatch, bot.id]);

  useEffect(() => {
    const previous = document.activeElement;
    if (!edgeShown(readEdgePull(), "right")) panel.current?.focus();
    return () => {
      // The chat's task summary leaves while the panel is open. Its toggle is always there.
      const target =
        previous instanceof HTMLElement && previous.isConnected
          ? previous
          : document.querySelector<HTMLElement>("[data-pac-panel-toggle]");
      target?.focus();
    };
  }, []);

  const profile = (
    <div className="pac-panel-profile">
      <PanelHero
        bot={bot}
        activeState={activeState}
        patch={patch}
        editorOpen={editor !== null}
        onToggleEditor={() => {
          if (editor) return closeEditor();
          if (pane) pacTell({ type: "close" });
          setEditor(page);
        }}
      />
      {editor && (
        <>
          <div
            className="fixed inset-0 z-20"
            aria-hidden="true"
            data-panel-scrim
            onClick={closeEditor}
          />
          <AvatarEditorCard
            key={bot.id}
            bot={bot}
            activeState={activeState}
            onPatch={patch}
            onClose={closeEditor}
          />
        </>
      )}
    </div>
  );

  return (
    <aside
      ref={panel}
      id={BOT_PANEL_ID}
      role="dialog"
      aria-label={bot.name}
      tabIndex={-1}
      className={sidePanelCls(overlay, "bot")}
      data-pac-bot-panel={overlay ? "overlay" : "beside"}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing)
          return;
        if (!event.currentTarget.contains(event.target as Node)) return;
        event.preventDefault();
        event.stopPropagation();
        if (editor) closeEditor();
        // One stray Escape must not throw away a change. Back and Cancel still leave.
        else if (hasTaskDraft(bot.id)) {
          if (!task) select(pacPhone ? "routines" : "details");
        } else if (!home) back();
        else close();
      }}
    >
      <div data-pac-panel-home="" className="@container min-h-0 flex-1">
        <div {...dragProps} className="pac-panel-toolbar">
          {!pacPhone && home && profile}
          {home ? (
            <button
              type="button"
              data-panel-entry="profile"
              onClick={() => select("profile")}
              aria-label={labels.profile}
            >
              <Settings size={18} aria-hidden="true" />
            </button>
          ) : (
            <>
              <button type="button" data-panel-back="" aria-label={t("rail.back")} onClick={back}>
                <ArrowLeft size={18} className="rtl:-scale-x-100" aria-hidden="true" />
              </button>
              <h2
                data-pac-task-title={task ? "" : undefined}
                className="min-w-0 truncate text-[15px] font-medium"
              >
                {task ? taskTitle(task) : pacPhone && pane ? pacLabel("Assistant") : labels[page]}
              </h2>
              {task?.page === "detail" && <PacTaskDelete key={task.id} bot={bot} id={task.id} />}
            </>
          )}
          <button
            type="button"
            data-panel-close=""
            aria-label={pacPhone ? `${t("common.close")} · ${labels[page]}` : t("common.close")}
            onClick={close}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        {pacPhone && pane && (
          <div data-pac-phone-inspector="">
            <div>
              <BotAvatar bot={bot} state={activeState} size={59} motion="none" motionKey={0} />
              <span className="min-w-0">
                <strong className="block truncate">{bot.name}</strong>
                <span className="block truncate">{bot.title}</span>
              </span>
            </div>
            <nav aria-label={bot.name}>
              {(["computer", "memory"] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  aria-pressed={tab === pane}
                  onClick={() => select(tab)}
                >
                  {labels[tab]}
                </button>
              ))}
            </nav>
          </div>
        )}
        {pacPhone && home && profile}
        {!pacPhone && home && (
          <div role="tablist" aria-label={bot.name}>
            {tabs.map((tab, index) => (
              <button
                key={tab}
                type="button"
                role="tab"
                data-panel-tab={tab}
                aria-selected={page === tab}
                tabIndex={page === tab ? 0 : -1}
                onClick={() => select(tab)}
                onKeyDown={(event) => {
                  let next: number;
                  switch (event.key) {
                    case "Home":
                      next = 0;
                      break;
                    case "End":
                      next = tabs.length - 1;
                      break;
                    case "ArrowRight":
                    case "ArrowLeft": {
                      const forward = (event.key === "ArrowRight") !== (document.dir === "rtl");
                      next = (index + (forward ? 1 : tabs.length - 1)) % tabs.length;
                      break;
                    }
                    default:
                      return;
                  }
                  event.preventDefault();
                  event.currentTarget.parentElement?.querySelectorAll("button")[next]?.focus();
                  select(tabs[next]!);
                }}
              >
                {labels[tab]}
              </button>
            ))}
          </div>
        )}
        <div
          ref={body}
          data-pac-panel-body=""
          data-panel-page={page}
          data-pac-tabbed={!pacPhone && home ? "" : undefined}
          data-pac-task-page={task ? "" : undefined}
          role={home ? "tabpanel" : "region"}
          aria-label={labels[page]}
          inert={!!pane}
          aria-hidden={!!pane}
        >
          {!pacPhone && (
            <>
              <Activity mode={page === "details" ? "visible" : "hidden"}>
                <div className="pac-tab-scroll" ref={conversations} data-pac-conversations="">
                  <PacBotRoutines bot={bot} onOpenRun={openedRun} />
                  <ThreadsPage bot={bot} />
                </div>
              </Activity>
              <Activity mode={page === "library" ? "visible" : "hidden"}>
                <div className="pac-tab-scroll">
                  <PacBotFiles bot={bot} />
                </div>
              </Activity>
            </>
          )}
          {pacPhone && page === "library" && <PacBotFiles bot={bot} />}
          {task ? (
            <PacTaskPage bot={bot} view={task} onOpenRun={openedRun} />
          ) : (
            page === "routines" && (
              <div data-pac-phone-info="">
                <PacBotRoutines bot={bot} onOpenRun={openedRun} />
              </div>
            )
          )}
          {page === "profile" && <BotProfile key={bot.id} bot={bot} patch={patch} />}
          {pacPhone && page === "details" && <ThreadsPage bot={bot} />}
          {page === "activity" && <PhoneBotInfo bot={bot} select={select} close={close} />}
        </div>
      </div>
    </aside>
  );
}
