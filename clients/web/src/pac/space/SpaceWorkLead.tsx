import { BotAvatar } from "@pac/mascot";
import { supervisorAppearance } from "./SupervisorButton";
import type { Bot, SupervisorPlan } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { BotIcon, ChevronDownIcon } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { Button } from "~/components/ui/button";
import { useStableCallback } from "~/hooks/useStableCallback";
import { observeResize } from "~/lib/observeResize";
import {
  animateLead,
  leadTransition,
  type LeadActivity,
  type LeadSnapshot,
} from "./spaceWorkLeadMotion";
import type { WorkLinkVariant } from "./spaceWorkLinks.logic";
import "./spaceWorkLead.css";

interface SpaceWorkLeadProps {
  call?: import("@t3tools/pac-contracts").SupervisorToolCall | undefined;
  plan?: SupervisorPlan | undefined;
  editor?: React.ReactNode;
  onRename?: () => void;
  dropProps?: React.HTMLAttributes<HTMLDivElement>;
  variant: WorkLinkVariant;
  selectVariant: (mode: WorkLinkVariant) => void;
  lead: Bot | undefined;
  phoneLeadLabel?: string | undefined;
  onChat: () => void;
  onInspect?: (() => void) | undefined;
  active?: boolean;
  onTrace?: (id: string | null) => void;
  historical: boolean;
}

export function SpaceWorkLead({
  call,
  plan,
  editor,
  onRename,
  dropProps,
  lead,
  phoneLeadLabel,
  variant,
  selectVariant,
  onChat,
  onInspect,
  active,
  onTrace,
  historical,
}: SpaceWorkLeadProps) {
  const gt = useGT();
  const root = useRef<HTMLDivElement>(null);
  const label = phoneLeadLabel ?? gt`Supervisor bot`;
  const leadKey = lead ? "bot:" + lead.botId : "lead";
  const { waiting, pose } = supervisorAppearance(lead, plan);
  const live = lead && !historical && !lead.paused;
  const activity: LeadActivity = !live
    ? "rest"
    : waiting || lead.activity?.status === "waiting"
      ? "approve"
      : call?.state === "running"
        ? "desk"
        : lead.activity?.status === "running"
          ? lead.activity.runningAction === "thinking"
            ? "think"
            : "desk"
          : plan?.state === "running"
            ? "desk"
            : plan?.state === "failed" || lead.activity?.status === "error"
              ? "failed"
              : plan?.state === "completed"
                ? "done"
                : plan?.state === "rejected"
                  ? "back"
                  : "rest";
  const labels = {
    desk: gt`Working`,
    rest: gt`Resting`,
    think: gt`Thinking`,
    approve: gt`Awaiting approval`,
    back: gt`Sent back`,
    failed: gt`Failed`,
    done: gt`Completed`,
  };
  const previous = useRef<LeadSnapshot | undefined>(undefined);
  const motion = useRef<(() => void) | undefined>(undefined);
  const stop = useStableCallback(() => {
    motion.current?.();
    motion.current = undefined;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Only animate newly observed changes, never replay a restored plan.
  useLayoutEffect(() => {
    const next = live ? { id: leadKey, activity, plan } : undefined;
    const change = next && leadTransition(previous.current, next);
    previous.current = next;
    if (!next || change || document.hidden) stop();
    if (change && root.current && !document.hidden)
      motion.current = animateLead(root.current, change);
  }, [leadKey, activity, plan, live, stop]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep the actor attached to the trunk as the split view resizes.
  useLayoutEffect(() => {
    const host = root.current!;
    const stage = host.closest<HTMLElement>("[data-work-stage]")!;
    const panes = stage.querySelector<HTMLElement>("[data-work-panes]")!;
    const calm = matchMedia("(prefers-reduced-motion: reduce)");
    function align() {
      const area = panes.getBoundingClientRect();
      const bounds = host.getBoundingClientRect();
      const size = area.width < 420 ? 48 : area.width < 900 ? 52 : 60;
      host.style.setProperty("--lead-trunk-x", area.left - bounds.left + 8.5 + "px");
      host.style.setProperty("--lead-size", size + "px");
      host.style.setProperty("--lead-scale", String(size / 48));
      stop();
    }
    align();
    const release = observeResize([stage, panes], align);
    calm.addEventListener("change", stop);
    return () => {
      stop();
      release();
      calm.removeEventListener("change", stop);
    };
  }, [stop]);

  function chat() {
    stop();
    onChat();
  }
  const trace = {
    onPointerEnter: () => onTrace?.(leadKey),
    onPointerLeave: () => onTrace?.(null),
  };

  return (
    <div
      ref={root}
      role="group"
      aria-label={gt`Supervisor bot actions`}
      data-work-lead=""
      data-phase={live ? activity : undefined}
      className="pointer-events-none shrink-0"
    >
      <canvas
        aria-hidden
        data-lead-route=""
        width={1}
        height={1}
        className="absolute inset-0 z-4 size-full"
      />
      <div
        aria-hidden
        data-work-aura={
          activity === "approve"
            ? "waiting-input"
            : activity === "desk" || activity === "think"
              ? "running"
              : "idle"
        }
        className="absolute inset-0 z-3 overflow-hidden rounded-[inherit]"
      >
        <canvas
          aria-hidden
          data-work-sweep=""
          hidden
          width={1}
          height={1}
          className="absolute inset-0 size-full"
        />
        <canvas data-work-halo="" width={1} height={1} className="absolute inset-0 size-full" />
      </div>
      <div data-lead-origin="" className="absolute inset-x-0 z-4">
        <button
          type="button"
          data-lead-actor=""
          aria-label={lead ? gt`Chat with supervisor bot` : label}
          onClick={chat}
          {...trace}
          className="pointer-events-auto absolute -top-6 -left-6 flex size-12 cursor-pointer items-center justify-center rounded-full"
        >
          {lead ? (
            <BotAvatar
              bot={lead}
              size={48}
              interactive={false}
              idleTricks={activity === "rest"}
              state={historical ? "idle" : pose}
            />
          ) : (
            <BotIcon size={24} />
          )}
        </button>
        <div
          {...dropProps}
          data-lead-bar=""
          className="pointer-events-auto absolute right-3 flex h-9 items-center whitespace-nowrap"
        >
          <button
            type="button"
            data-work-source={leadKey}
            data-lit={active || undefined}
            onClick={onInspect ?? chat}
            onDoubleClick={onRename}
            {...trace}
            className="max-w-48 cursor-pointer truncate pr-2 text-sm leading-5.5 font-semibold"
          >
            {label}
            {!phoneLeadLabel && lead && !/^(主管|主管 Bot|Supervisor bot)$/iu.test(lead.name) && (
              <span className="ml-2 text-xs font-normal text-pac-muted">{lead.name}</span>
            )}
          </button>
          {editor}
          {live && (
            <Button
              variant="ghost-muted"
              onClick={chat}
              title={[
                plan?.question,
                call &&
                  `${call.name} · ${call.state === "failed" ? gt`Failed` : call.state === "running" ? gt`Working` : gt`Completed`}`,
              ]
                .filter(Boolean)
                .join("\n")}
              data-lead-status=""
            >
              <span role="status" className="truncate">
                {labels[activity]}
                {!!plan?.tasks.length &&
                  " " +
                    plan.tasks.filter((t) => t.state === "completed").length +
                    "/" +
                    plan.tasks.length}
              </span>
            </Button>
          )}
          <Menu>
            <MenuTrigger
              render={<Button variant="ghost-muted" data-lead-choose="" aria-label={gt`View`} />}
            >
              <ChevronDownIcon className="size-3.5" />
            </MenuTrigger>
            <MenuPopup align="start" sideOffset={4}>
              {(
                [
                  ["light", gt`Light paths`],
                  ["ascii", gt`ASCII tree`],
                  ["align", gt`Aligned`],
                ] as const
              ).map(([value, label]) => (
                <MenuItem key={value} onClick={() => selectVariant(value)}>
                  <span className="flex-1">{label}</span>
                  {variant === value && <span aria-hidden>✓</span>}
                </MenuItem>
              ))}
            </MenuPopup>
          </Menu>
        </div>
      </div>
    </div>
  );
}
