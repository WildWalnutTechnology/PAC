import { BotAvatar } from "@pac/mascot";
import type { Bot, SupervisorPlan } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { Maximize2Icon, PanelRightIcon, XIcon } from "lucide-react";
import { useLayoutEffect, useState } from "react";
import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import { projectBotState } from "../bots/ProjectBotRows";
import { botFrameWindow, postToBotFrame, useBotFrame } from "../bots/botFrame";

interface Identity {
  bot: Bot;
  plan: SupervisorPlan | undefined;
}

export function supervisorAppearance(bot: Bot | undefined, plan: SupervisorPlan | undefined) {
  const waiting = plan?.state === "pending" || plan?.tasks.some((t) => t.state === "waiting");
  const live = bot ? projectBotState(bot) : "idle";
  const pose =
    live !== "idle"
      ? live
      : waiting
        ? "needYou"
        : plan?.state === "running"
          ? "running"
          : plan?.state === "completed"
            ? "done"
            : "idle";
  return { waiting, pose } as const;
}

export function SupervisorButton({
  bot,
  plan,
  onOpen,
  panelOpen,
  disabled,
}: Identity & {
  onOpen: () => void;
  panelOpen?: boolean;
  disabled?: boolean;
}) {
  const gt = useGT();
  const { waiting, pose } = supervisorAppearance(bot, plan);
  const collapsed = panelOpen === undefined;
  return (
    <button
      type="button"
      data-space-supervisor-button={collapsed ? "collapsed" : "header"}
      aria-label={(collapsed ? gt`Supervisor bot` : gt`Bot`) + " · " + bot.name}
      aria-expanded={panelOpen ?? false}
      disabled={disabled}
      className={cn(
        "inline-flex h-10 min-w-0 items-center gap-1.5 rounded-full border border-pac-fg/[0.06] bg-pac-card pr-3 pl-1.5 text-sm font-medium text-pac-fg shadow-xs enabled:cursor-pointer enabled:hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus focus-visible:outline-none",
        collapsed ? "ml-1 max-w-[min(15rem,28vw)]" : "pointer-events-auto max-w-60",
      )}
      onClick={onOpen}
    >
      <span className="flex shrink-0">
        <BotAvatar bot={bot} state={pose} size={28} motion follow />
      </span>
      <span dir="auto" className="min-w-0 truncate">
        {bot.name}
      </span>
      <span
        aria-hidden
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          waiting || pose === "needYou"
            ? "bg-pac-warn"
            : pose === "error"
              ? "bg-pac-bad"
              : pose === "idle"
                ? "bg-pac-running-blue"
                : "bg-pac-focus",
        )}
      />
    </button>
  );
}

export interface SupervisorSidebarProps extends Identity {
  onExpand: () => void;
  onClose: () => void;
}

// PAC owns the identity and window controls. The Bot app keeps its own conversation
// actions in the gap between them, including the original menus and keyboard handlers.
export function SupervisorHeader({
  sidebar,
  origin,
}: {
  sidebar: SupervisorSidebarProps;
  origin?: string | null;
}) {
  const gt = useGT();
  const frame = useBotFrame();
  const [actions, setActions] = useState<number | null>(null);
  const active = !!origin && frame?.origin === origin && frame.ready;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- negotiate the header only while the shared frame is in this sidebar.
  useLayoutEffect(() => {
    if (!active) return;
    const child = botFrameWindow();
    if (!child) return;
    const receive = (event: MessageEvent) => {
      if (
        event.source !== child ||
        event.origin !== origin ||
        event.data?.source !== "pac-omb" ||
        event.data.type !== "supervisor-bar"
      )
        return;
      const width = event.data.width;
      setActions(Number.isFinite(width) && width > 0 ? Math.ceil(width) : null);
    };
    window.addEventListener("message", receive);
    child.postMessage({ source: "pac", type: "supervisor-bar", value: true }, origin);
    return () => {
      window.removeEventListener("message", receive);
      child.postMessage({ source: "pac", type: "supervisor-bar", value: false }, origin);
      setActions(null);
    };
  }, [active, origin]);
  const toggle = () => postToBotFrame({ type: "panel", value: !frame?.panelOpen });
  const expand = gt`Expand` + " · " + gt`Supervisor bot`;
  const close = gt`Close` + " · " + gt`Supervisor bot`;
  const shared = active && actions !== null;
  return (
    <header
      data-space-supervisor-header=""
      className={cn(
        "relative z-10 flex h-[60px] min-w-0 shrink-0 items-center gap-2 px-3",
        shared ? "pointer-events-none" : "bg-background",
      )}
    >
      <SupervisorButton
        bot={sidebar.bot}
        plan={sidebar.plan}
        panelOpen={!!frame?.panelOpen}
        disabled={!active}
        onOpen={toggle}
      />
      <div className="ml-auto shrink-0" style={shared ? { width: actions } : undefined} />
      <div className="pointer-events-auto flex shrink-0 items-center gap-1">
        {active && !shared && (
          <Button
            size="icon-sm"
            variant="ghost-muted"
            aria-label={gt`Bot` + " · " + gt`Details`}
            aria-pressed={!!frame?.panelOpen}
            onClick={toggle}
          >
            <PanelRightIcon />
          </Button>
        )}
        <Button
          size="icon-sm"
          className="size-8"
          variant="ghost-muted"
          title={expand}
          aria-label={expand}
          onClick={sidebar.onExpand}
        >
          <Maximize2Icon />
        </Button>
        <Button
          size="icon-sm"
          className="size-8"
          variant="ghost-muted"
          title={close}
          aria-label={close}
          onClick={sidebar.onClose}
        >
          <XIcon />
        </Button>
      </div>
    </header>
  );
}
