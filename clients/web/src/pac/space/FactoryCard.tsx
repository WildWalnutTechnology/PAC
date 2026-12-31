// oxlint-disable shadcn/no-unknown-classes -- Factory uses scoped classes defined in factory.css.
import { useGT, useMessages } from "gt-react";
import {
  Check,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleHelp,
  CircleX,
  Clock,
  Link2,
  WifiOff,
} from "lucide-react";
import type { ComponentProps, CSSProperties, ReactNode } from "react";
import { formatElapsedDurationLabel } from "~/timestampFormat";
import type { FactoryAssignee, FactoryItem, FactorySession } from "./FactoryBoard";
import { cardTime, inFlight } from "./factory.logic";

export const toneOf = (person: FactoryAssignee | undefined) =>
  (person?.color ? { "--fac-tone": person.color } : {}) as CSSProperties;

/** The priority mark. Solid bars stay readable at this size, where a line icon would not. */
export function Rank(props: ComponentProps<"svg">) {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden={!props["aria-label"]} {...props}>
      <path d="M3 10h2.4v3H3zM6.8 7h2.4v6H6.8zM10.6 4H13v9h-2.4z" />
    </svg>
  );
}

/** A Bot shows its own look, any other agent its official logo. */
export function Face({
  person,
  phase,
  size,
}: {
  person: FactoryAssignee | undefined;
  phase?: string | undefined;
  size?: number;
}) {
  return (
    <span className="fac-face" data-kind={person?.kind} aria-hidden="true">
      {person ? (person.face?.(phase, size) ?? person.icon) : <CircleHelp />}
    </span>
  );
}

/** Names a lost connection in the sidebar's words. */
export function useConnectionLabel() {
  const gt = useGT();
  return (connection: NonNullable<FactorySession["connection"]>) =>
    connection === "connecting"
      ? gt`Connecting`
      : connection === "reconnecting"
        ? gt`Reconnecting`
        : gt`Offline`;
}

function CardState({ task, turn, now }: { task: FactoryItem; turn: number; now: number }) {
  const gt = useGT();
  const m = useMessages();
  const connectionLabel = useConnectionLabel();
  const { run, state } = task;
  const line = (tone: string, icon: ReactNode, text: string, detail = "") => (
    <span className="fac-card-state" data-tone={tone}>
      {icon}
      <span>{detail ? text + " " + detail : text}</span>
    </span>
  );
  if (task.id === null && task.connection)
    return line("todo", <WifiOff />, connectionLabel(task.connection));
  if (run?.phase === "failed") return line("bad", <CircleX />, gt`执行失败`);
  if (run?.phase === "waiting") return line("warn", <CircleAlert />, gt`等你处理`);
  if (run && inFlight(run)) {
    const long = run.startedAt && run.startedAt <= now - 60_000;
    return (
      <>
        {run.phase === "starting"
          ? line("run", null, gt`正在启动`)
          : line(
              "run",
              null,
              gt`执行中`,
              long
                ? "· " + formatElapsedDurationLabel(new Date(run.startedAt!).toISOString(), now, m)
                : "",
            )}
        <span className="fac-flow" aria-hidden="true" />
      </>
    );
  }
  if (task.id === null) return null;
  const at = cardTime(task.time, now);
  if (state === 3) return line("done", <CircleCheck />, gt`已完成`, at);
  if (state === 2) return line("ok", <Check />, run ? gt`已交付` : gt`待确认`, at);
  if (state === 1) return line("todo", <Clock />, task.returned ? gt`已退回修改` : gt`进行中`, at);
  return line(
    "todo",
    <CircleDashed />,
    turn === 1 ? gt`下一个执行` : turn ? gt`排在第 ${{ turn }} 位` : gt`未开始`,
  );
}

export function FactoryCard({
  task,
  person,
  topic,
  hue,
  turn,
  now,
  held,
  ...button
}: {
  task: FactoryItem;
  person: FactoryAssignee | undefined;
  topic: string;
  /** Which color marks the project. A card outside every project has none. */
  hue: number;
  turn: number;
  now: number;
  held: boolean;
} & Pick<
  ComponentProps<"button">,
  "draggable" | "onClick" | "onContextMenu" | "onDragStart" | "onDragEnd"
>) {
  const gt = useGT();
  return (
    <button
      type="button"
      className="fac-card"
      data-factory-card={task.id ?? undefined}
      data-factory-session={task.id === null ? task.session : undefined}
      data-held={held || undefined}
      style={toneOf(person)}
      {...button}
    >
      <span className="fac-card-head">
        {task.priority === "高" && (
          <Rank
            className="fac-p0"
            role="img"
            aria-label={gt`${{ priority: task.priority }}优先级`}
          />
        )}
        {task.id === null ? gt`Thread` : "PAC-" + task.id}
        {task.id !== null && task.session && <Link2 aria-label={gt`已关联会话`} />}
        <span className="fac-topic" data-hue={hue < 0 ? undefined : hue % 6}>
          <span>{topic}</span>
        </span>
      </span>
      <b>{task.title}</b>
      <CardState task={task} turn={turn} now={now} />
      <span className="sr-only">{person?.name ?? gt`设备上不可用`}</span>
      <Face
        person={person}
        phase={
          task.state === 3 || (task.id === null && task.connection) ? undefined : task.run?.phase
        }
      />
    </button>
  );
}
