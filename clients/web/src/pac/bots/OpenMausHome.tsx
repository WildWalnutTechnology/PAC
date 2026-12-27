import { appUsage } from "../analytics";
import { createPortal } from "react-dom";

import { PhoneBotHeader, PhoneBotPending, usePhoneBotEntry } from "./PhoneBotOpening";
import { usePhonePageBack } from "../shell/PhoneNavigation";
import { usePacCompact } from "../shell/pacPhone";
import { offerFrameDownload } from "../files/fileActions";
import { useIs3DTheme } from "../themes/themeStore";
import { BrainIcon, MonitorIcon } from "lucide-react";
import { useGT, useLocale } from "gt-react";
import { useOpeningBotGrant } from "./useOpeningBotGrant";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useState } from "react";

import { cn } from "~/lib/utils";
import { Button } from "~/components/ui/button";
import { useSidebar } from "~/components/ui/sidebar";
import { SupervisorHeader, type SupervisorSidebarProps } from "../space/SupervisorButton";
import { BotChatComposer } from "./BotChatComposer";
import { useBotAvatarSync } from "./useHomeLooks";
import { useOpeningBotDraft } from "./botRoster";
import { useTheme } from "~/hooks/useTheme";
import { useStableCallback } from "~/hooks/useStableCallback";

import { PacConversationSkeleton } from "../PacSkeletons";
import { PacComputerGate, PacPageFrame, PacPageMessage } from "../PacPageFrame";
import { useChatNavigation } from "../shell/chatNavigation";
import { usePacApiFor, usePacComputer } from "../usePacApi";

import { BotPanel, BotPanelResize, type BotPane, type BotTabLabels } from "./BotPanel";
import {
  botFrameKey,
  botFrameWindow,
  openBotFrame,
  parkBotFrame,
  placeBotFrame,
  presentPhoneBot,
  postToBotFrame,
  setBotFramePlace,
  useBotFrame,
} from "./botFrame";

/**
 * The Bot app. Bots, conversations and approvals belong to the OpenMausBot instance on the
 * computer, which also serves this interface; PAC provides the session, tools, skills and memory.
 * The app's frame outlives this view (`botFrame.ts`), so switching back to BOTS is instant.
 */
export function OpenMausHome(props: {
  /** A Bot id from a link; opens that Bot's conversation. */
  readonly botId?: string | undefined;
  readonly supervisor?: React.ReactNode;
  readonly sidebar?: SupervisorSidebarProps | undefined;
  readonly conversation?: { bot: string; thread?: string | undefined } | undefined;
}) {
  const gt = useGT();
  const compact = usePacCompact();
  const avatarStyle = useIs3DTheme() ? "3d" : "card";
  const { bot, thread } = props.conversation ?? {};
  const path = bot
    ? "active/" + encodeURIComponent(bot) + (thread ? "/" + encodeURIComponent(thread) : "")
    : (props.botId ?? "chats");
  const { entry, back: returnToBots } = usePhoneBotEntry(path);
  const { computer } = usePacComputer();
  const environmentId = computer?.environmentId ?? null;
  const openingApi = useOpeningBotGrant(environmentId);
  const api = usePacApiFor(environmentId) ?? openingApi;
  const locale = useLocale();
  const router = useRouter();
  const paths = useChatNavigation();
  // On a desktop PAC's own sidebar lists the Bots, so the app leaves its roster out.
  const { isMobile } = useSidebar();
  const place = api?.connection.baseUrl ?? null;
  const [pane, setPane] = useState<BotPane | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- report the same committed pane for frame and native tab selections.
  useEffect(() => {
    if (pane) appUsage(environmentId).action(`bot_${pane}_opened`);
  }, [environmentId, pane]);
  const labels = [
    { id: "memory", label: gt({ context: "AIOS saved memories" })`Memory`, Icon: BrainIcon },
    { id: "computer", label: gt`Computer`, Icon: MonitorIcon },
  ] as const;
  const { resolvedTheme } = useTheme();
  // The slot can appear after the offscreen frame, once a connection is available.
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const roster = !!props.sidebar || (!compact && !isMobile);
  const key = botFrameKey({ place, locale, roster });
  const frame = useBotFrame();
  const current = frame?.key === key ? frame : null;
  useBotAvatarSync(api, current?.origin ?? null, !!current?.loaded);
  const title = gt`BOTS`;
  // The look the app starts with. Later changes reach it by message, without a new session.
  const [openingTheme] = useState(resolvedTheme);
  const [openingStyle] = useState(avatarStyle);
  const back = useStableCallback(() => {
    if (pane || current?.panelOpen) {
      setPane(null);
      postToBotFrame({ type: "panel", value: false });
    } else returnToBots();
  });
  usePhonePageBack(compact ? back : null);
  const [surface, setSurface] = useState<HTMLDivElement | null>(null);

  const attachPhoneSlot = useStableCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    const viewport = presentPhoneBot(node);
    setSurface(viewport.lot);
    return viewport.hide;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the frame belongs to a single connected computer
  useLayoutEffect(() => {
    setBotFramePlace(api, environmentId);
  }, [api, environmentId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- select in the persistent app before its previous conversation can paint
  useLayoutEffect(() => {
    if (!api) return;
    openBotFrame({
      api,
      key,
      botId: props.botId,
      theme: openingTheme,
      avatarStyle: openingStyle,
      ...(bot ? { conversation: { bot, thread } } : {}),
      locale,
      roster,
      title,
    });
  }, [api, key, props.botId, openingTheme, locale, roster, title, bot, thread, openingStyle]);

  // A layout effect: its cleanup runs while this view is still in the page, so the frame can move out.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves the app's frame, a DOM node outside React, into this view and back out
  useLayoutEffect(() => {
    if (compact || !slot || !current?.origin) return;
    placeBotFrame(slot);
    return () => parkBotFrame(slot);
  }, [compact, slot, current?.origin]);

  // The app opens PAC's panels, closes them, and leaves for 对话.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens to the embedded Bot app, a separate document
  useEffect(() => {
    const origin = current?.origin;
    if (!origin) return;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== origin || event.source !== botFrameWindow()) return;
      const editor = (compact ? surface : slot)?.querySelector("iframe");
      if (editor && !editor.inert && editor.contentWindow === event.source)
        offerFrameDownload(event.data);
      const data = event.data as {
        source?: unknown;
        type?: unknown;
        open?: unknown;
        value?: unknown;
      } | null;
      if (data?.source !== "pac-omb") return;
      if (data.type === "back-to-bots" && compact && editor && !editor.inert) {
        back();
        return;
      }
      if ((data.type === "section" && data.value === "plain") || data.type === "open-chats")
        void router.navigate({ href: paths.plain });
      if (data.type === "computer" || data.type === "memory") setPane(data.type);
      // PAC's panel lies over the app's own; when that one closes, both are gone.
      if (data.type === "close" || (data.type === "panel" && data.open === false)) setPane(null);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [current?.origin, compact, paths.plain, router, slot, surface, back]);

  const appPanelOpen = current?.panelOpen === true;
  const show = (next: BotPane) => {
    setPane(next);
    // The chat makes room the same way whichever tab is open: PAC's panel lies over the app's.
    if (!appPanelOpen) postToBotFrame({ type: "panel", value: true });
  };

  // The app's panel tabs show which of PAC's panels is open.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the embedded Bot app, a separate document, which PAC panel is open
  useEffect(() => {
    if (current?.loaded) postToBotFrame({ type: "pane", value: pane });
  }, [current?.loaded, pane]);

  // The app's own "system" look follows PAC's light or dark setting.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the embedded Bot app, a separate document, which look PAC shows
  useEffect(() => {
    if (current?.loaded) postToBotFrame({ type: "theme", value: resolvedTheme, avatarStyle });
  }, [current?.loaded, resolvedTheme, avatarStyle]);

  // Never paint the parked document over the local draft while changing conversations.
  const shown = Boolean(current?.ready);
  const failed = current?.failed ?? null;
  const desktopDraft = useOpeningBotDraft(
    roster && !shown && !current?.selection && !props.botId && !bot ? environmentId : null,
  );
  const draft =
    compact && !shown && entry && bot && thread
      ? { id: "bot:" + bot + ":" + thread, title: entry.name || title }
      : desktopDraft;
  const pending = compact ? (
    <PhoneBotPending />
  ) : (
    <PacConversationSkeleton draftTitle={draft?.title} />
  );
  const tabs: BotTabLabels | null = current?.tabs ?? null;
  const inApp = shown && tabs !== null && !failed;
  const phoneModal = compact && shown && !failed && current?.phoneModal === true;
  const overlays = (
    <>
      {/* Touch events in a child document do not bubble up to the phone's edge gesture. */}
      {compact && shown && !pane && !phoneModal && (
        <div
          data-pac-bot-edge=""
          aria-hidden
          className="absolute inset-y-0 left-0 w-4 touch-pan-y"
        />
      )}
      {!shown && (
        <div className="absolute inset-0 flex overflow-hidden bg-background">{pending}</div>
      )}
      {environmentId && ((shown && current?.origin) || draft) && (
        <BotChatComposer
          key={`composer:${environmentId}`}
          environmentId={environmentId}
          origin={shown ? (current?.origin ?? "") : ""}
          covered={phoneModal}
          draft={draft}
        />
      )}
      {shown && current?.resizablePanel && current.panelBody && !compact && (
        <BotPanelResize key={`resize:${current.selection?.id ?? "room"}`} />
      )}
      {shown && (pane || (!compact && appPanelOpen && current?.panelBody && current.selection)) && (
        <BotPanel
          key={JSON.stringify([environmentId, current?.selection?.id])}
          pane={pane}
          body={current?.panelBody ?? null}
          selection={current?.selection ?? null}
          tabs={inApp ? tabs : null}
          show={show}
          openTab={(tab) => {
            setPane(null);
            postToBotFrame({ type: "panel", value: true, tab });
          }}
          close={() => {
            setPane(null);
            postToBotFrame({ type: "panel", value: false });
          }}
        />
      )}
    </>
  );
  // Keep the WebKit slot fixed when the inspector slides over the conversation.
  // In a hosted frame only the chat reserves the bar's space, not its full-screen panels.
  const overlayBar =
    compact && !failed && (current?.hostBar || (!shown && window.__pacFormFactor === "phone"));
  const inspectorReady = appPanelOpen && (!current?.phoneNavigation || current.panelMounted);
  const phoneBar = !props.sidebar &&
    compact &&
    !phoneModal &&
    (!shown || failed || (current?.hostBar ? !inspectorReady : !current?.phoneNavigation)) && (
      <PhoneBotHeader
        title={(shown ? current?.selection?.name : undefined) || entry?.name || title}
        bot={(shown ? current?.selection?.id : undefined) ?? bot ?? null}
        fromTasks={entry?.fromTasks}
        panel={Boolean(pane || appPanelOpen)}
        toggle={
          shown && !failed
            ? () => {
                if (pane || appPanelOpen) back();
                else postToBotFrame({ type: "panel", value: true });
              }
            : undefined
        }
      />
    );
  const content = (
    <>
      {props.supervisor}
      {!overlayBar && phoneBar}
      {props.sidebar ? (
        <div className={cn("shrink-0", shown && !failed && "-mb-[60px]")}>
          <SupervisorHeader
            sidebar={props.sidebar}
            origin={shown && !failed ? (current?.origin ?? null) : null}
          />
        </div>
      ) : (
        /* The Bot panel's entries in a narrow window, until the Bot app shows its own list. */
        <div
          className="flex shrink-0 items-center border-b border-border px-3 py-1.5 *:pb-0"
          data-pac-bot-strip=""
          hidden={compact || inApp || !isMobile}
        >
          <div className="ml-auto flex items-center gap-1">
            {labels.map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                aria-label={label}
                aria-pressed={pane === id}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-pac-sm font-medium text-pac-fg transition-colors hover:bg-muted aria-pressed:bg-primary aria-pressed:text-primary-foreground focus-visible:ring-2 focus-visible:ring-pac-focus focus-visible:ring-inset"
                onClick={() => setPane(pane === id ? null : id)}
              >
                <Icon className="size-4" />
                <span className="hidden sm:inline">{label}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      {/* The Bot session already checks the connection. A parked conversation
          needs no separate /pac/system round trip before it can be shown. */}
      {!api && (!draft || computer?.status === "offline") ? (
        <PacComputerGate placeholder={<div className="relative flex flex-1">{pending}</div>}>
          {() => <div className="relative flex flex-1">{pending}</div>}
        </PacComputerGate>
      ) : failed?.missing ? (
        <PacPageMessage title={gt`Update ACO on this computer to use Bots.`} />
      ) : failed ? (
        <PacPageMessage
          title={gt`Something went wrong.`}
          detail={failed.message}
          action={
            <Button variant="outline" onClick={failed.retry}>
              {gt`Try again`}
            </Button>
          }
        />
      ) : (
        <div
          className="@container/bots relative flex min-h-0 min-w-0 flex-1 overflow-hidden"
          data-pac-openmaus-home=""
        >
          <div
            ref={compact ? attachPhoneSlot : setSlot}
            className="flex min-h-0 min-w-0 flex-1"
            data-pac-bot-slot=""
          />
          {compact
            ? surface &&
              createPortal(
                <>
                  {overlays}
                  {overlayBar && phoneBar}
                </>,
                surface,
              )
            : overlays}
        </div>
      )}
    </>
  );
  return props.sidebar ? (
    content
  ) : (
    <PacPageFrame className={compact ? "bg-(--pac-touch-canvas)" : ""}>{content}</PacPageFrame>
  );
}
