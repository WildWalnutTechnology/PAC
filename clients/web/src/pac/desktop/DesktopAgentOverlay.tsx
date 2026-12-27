import type { EnvironmentId } from "@t3tools/contracts";
import {
  desktopChatThreadId,
  isExternalDesktopOwner,
  type DesktopHandback,
  type DesktopSpace,
} from "@t3tools/pac-contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { HandIcon, PlayIcon, SquareIcon } from "lucide-react";
import { useState } from "react";

import { toastManager } from "~/components/ui/toast";

import { isPacApiError, type PacApi } from "../api";
import { pacPagePath } from "../pages.logic";
import { PacStatusDot } from "../shell/PacStatusDot";
import { setSpaceControlAction, stopSpaceTask } from "./desktopStore";
import { useSpaceTasks } from "./useSpaceTasks";

import { DesktopHandbackDialog } from "./DesktopHandbackDialog";
import { deviceViewerId } from "./desktopViewer";

interface DesktopAgentOverlayProps {
  readonly api: PacApi | null;
  readonly computerKey: string;
  readonly environmentId: EnvironmentId | null;
  readonly space: DesktopSpace;
}

export function DesktopAgentOverlay(props: DesktopAgentOverlayProps) {
  const agent = props.space.agent;
  const taskStatus = useSpaceTasks(agent ? props.environmentId : null);
  const waiting = taskStatus(props.space) === "waiting-input";
  return agent ? <DesktopAgentControls {...props} agent={agent} waiting={waiting} /> : null;
}

function DesktopAgentControls(
  props: DesktopAgentOverlayProps & {
    readonly waiting: boolean;
    readonly agent: NonNullable<DesktopSpace["agent"]>;
  },
) {
  const gt = useGT();
  const navigate = useNavigate();
  const [busy, setBusy] = useState<"take" | "release" | "stop" | null>(null);
  const [viewerId] = useState(deviceViewerId);
  const { agent } = props;

  const isTakeover = agent.status !== "running";
  const paused = agent.status === "waiting-input";
  const holding = paused || agent.takeoverBy?.viewerId === viewerId;
  const disabled = busy !== null || !props.api;
  const state = props.waiting ? "waiting-input" : agent.status;
  const threadId = desktopChatThreadId(props.space);
  const external = isExternalDesktopOwner(agent.threadId);
  const botId = agent.botId ?? props.space.boundBotId;

  const jumpToChat = () => {
    if (botId) {
      void navigate({ to: pacPagePath("bots", botId) });
      return;
    }
    if (props.environmentId && threadId) {
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: props.environmentId, threadId },
      });
    }
  };

  const handBack = async (choice?: DesktopHandback) => {
    if (!props.api) throw new Error(gt`Offline`);
    return setSpaceControlAction(props.api, props.computerKey, props.space.spaceId, {
      action: "release",
      viewerId,
      expectedGeneration: agent.generation,
      resume: !choice || choice.decision === "continue",
      ...choice,
    });
  };

  const handleControl = async (action: "take" | "release" | "stop") => {
    if (disabled) return;
    setBusy(action);
    try {
      if (action === "take") {
        await setSpaceControlAction(props.api, props.computerKey, props.space.spaceId, {
          action,
          viewerId,
          expectedGeneration: agent.generation,
        });
      } else if (action === "release") {
        await handBack();
      } else {
        await stopSpaceTask(props.api, props.computerKey, props.space.spaceId, agent.generation);
        toastManager.add({ type: "success", title: gt`Stop requested` });
      }
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: isPacApiError(cause) ? cause.message : String(cause),
      });
    }
    setBusy(null);
  };

  const primaryAction = (
    <button
      type="button"
      disabled={disabled}
      onClick={
        holding && agent.handbackSupported
          ? undefined
          : () => void handleControl(holding ? "release" : "take")
      }
      className="inline-flex h-8 cursor-pointer items-center gap-2 rounded-full bg-pac-action px-4 text-xs font-medium text-pac-ink outline-none transition-[transform,opacity] duration-120 hover:opacity-90 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus active:scale-98 active:duration-75 disabled:opacity-50"
    >
      {holding ? <PlayIcon size={14} /> : <HandIcon size={14} />}
      {paused ? gt`Resume draft` : holding ? gt`Hand back` : gt`Take over`}
    </button>
  );

  return (
    <div
      data-pac-agent-overlay={state}
      className="pointer-events-none absolute inset-0 z-50 overflow-hidden"
    >
      {/* Paper 07.4 / 07.8 / 26.1: bottom-center floating Control Capsule (48px height, full-pill geometry). */}
      <div className="pointer-events-none absolute inset-x-0 bottom-5 flex justify-center px-4">
        <div
          role="region"
          aria-label={gt`Agent activity`}
          data-pac-agent-capsule={state}
          className="pointer-events-auto flex h-12 max-w-full items-center gap-3 ps-4 pe-2 backdrop-blur-md"
        >
          <button
            type="button"
            onClick={jumpToChat}
            disabled={!threadId && !botId}
            className="group flex min-w-0 cursor-pointer items-center gap-3 rounded-full py-1 pe-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus disabled:cursor-default"
          >
            <PacStatusDot status={state === "running" ? "running" : "decision"} />
            <div className="min-w-0">
              <div className="max-w-52 truncate text-pac-sm leading-tight font-medium text-pac-fg group-enabled:group-hover:underline">
                {agent.taskTitle}
              </div>
              <div className="truncate text-xs leading-tight text-pac-muted">
                {paused
                  ? gt`Draft paused`
                  : holding
                    ? gt`Waiting for you to hand back control`
                    : isTakeover
                      ? gt`Another viewer is in control`
                      : props.waiting
                        ? gt`Needs attention`
                        : gt`${{ agent: agent.agentLabel }} running`}
              </div>
            </div>
          </button>

          <div className="flex shrink-0 items-center gap-2">
            {holding && agent.handbackSupported ? (
              <DesktopHandbackDialog
                key={agent.generation}
                title={agent.taskTitle}
                paused={paused}
                external={external}
                trigger={primaryAction}
                submit={handBack}
              />
            ) : (
              primaryAction
            )}
            {!isTakeover && (threadId || external) && (
              <button
                type="button"
                disabled={disabled}
                onClick={() => void handleControl("stop")}
                className="inline-flex h-8 cursor-pointer items-center gap-2 rounded-full border border-pac-bad/55 bg-transparent px-3 text-xs font-medium text-pac-bad-text outline-none transition-[transform,background-color,border-color] duration-120 hover:border-pac-bad hover:bg-pac-bad/10 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus active:scale-98 active:duration-75 disabled:opacity-50"
              >
                <SquareIcon size={14} />
                {gt`Stop`}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
