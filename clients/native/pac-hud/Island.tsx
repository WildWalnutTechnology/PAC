import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
} from "react";
import { Bell, ChartPie, Monitor, Cloud, Send, CircleAlert, Check } from "lucide-react";
import type { DesktopNotchState, DesktopNotchThread } from "@t3tools/pac-bridge";
import {
  Avatar,
  Devices,
  PAC_LOGO_PATHS,
  PAC_LOGO_VIEW_BOX,
  Trail,
  Quotas,
  Curve,
  peak,
  Ring,
  remaining,
} from "./IslandPanels";
import { useHoverMachine } from "./vendor/hover";

import type { Page } from "./index";
import { useDropQueue, type DropTarget } from "./dropQueue";

function Logo() {
  return (
    <svg
      className="pacMark"
      viewBox={PAC_LOGO_VIEW_BOX}
      fill="none"
      stroke="currentColor"
      strokeWidth="64"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-label="PAC"
    >
      {PAC_LOGO_PATHS.map((path) => (
        <path key={path} d={path} />
      ))}
    </svg>
  );
}
function Dots() {
  return (
    <span className="runDots">
      <i />
      <i />
      <i />
    </span>
  );
}
type Live = NonNullable<DesktopNotchState["live"]>;
interface Job {
  id: string;
  name: string;
  title: string;
  project?: string | null;
  provider?: string;
  bot?: Live["runs"][number];
  tone: "working" | "approval" | "input";
  thread?: DesktopNotchThread;
  open: () => void;
}
function jobsOf(state: DesktopNotchState) {
  const jobs: Job[] = [];
  for (const thread of state.threads) {
    const { tone, environmentId, threadId } = thread;
    if (tone !== "working" && tone !== "approval" && tone !== "input") continue;
    const name = state.agents?.find((a) => a.key === thread.agentKey)?.name || thread.provider;
    jobs.push({
      id: JSON.stringify([environmentId, threadId, thread.approval?.requestId]),
      name,
      provider: thread.provider,
      title: thread.question || thread.title,
      project: thread.project,
      tone,
      thread,
      open: () => window.notch.act({ type: "open", environmentId, threadId }),
    });
  }
  const live = state.live;
  if (live)
    for (const run of live.runs) {
      jobs.push({
        id: run.id,
        name: run.name,
        bot: run,
        title: run.title,
        tone: run.waiting,
        open: () => window.notch.act({ type: "bot", scope: live.scope, id: run.id }),
      });
    }
  const rank = { approval: 0, input: 1, working: 2 };
  return jobs.sort((a, b) => rank[a.tone] - rank[b.tone]);
}

function Pile({ jobs, motion, small = false }: { jobs: Job[]; motion: boolean; small?: boolean }) {
  return (
    <span className={"botPile" + (jobs.length === 1 ? " single" : "")}>
      {jobs.slice(0, 3).map((job) => (
        <Avatar
          key={job.id}
          job={job}
          motion={motion}
          size={small ? 15 : jobs.length === 1 ? 21 : 17}
        />
      ))}
    </span>
  );
}

function Work({
  jobs,
  motion,
  state,
  zh,
  selected,
  view,
  back,
}: {
  jobs: Job[];
  motion: boolean;
  state: DesktopNotchState;
  zh: boolean;
  selected: Job | undefined;
  view: (id: string) => void;
  back: () => void;
}) {
  if (!jobs.length)
    return <div className="resting">{zh ? "暂无进行中的工作" : "No active work"}</div>;
  const status = (j: Job) =>
    j.tone === "approval"
      ? zh
        ? "待批准"
        : "Review"
      : j.tone === "input"
        ? zh
          ? "待回复"
          : "Reply"
        : zh
          ? "运行中"
          : "Running";
  const buttons = (job: Job) => {
    const thread = job.thread,
      approval = thread?.approval;
    if (!thread || !approval || approval.status === "failed")
      return (
        <button className="secondary" onClick={job.open}>
          {approval?.status === "failed" ? state.labels.failure + " · " : ""}
          {state.labels.open}
        </button>
      );
    const decide = (decision: "accept" | "decline") => {
      // A real request must be read in full before a decision is dispatched.
      if (!selected) {
        view(job.id);
        return;
      }
      if (approval.status === "ready")
        window.notch.act({
          type: "approval",
          decision,
          requestId: approval.requestId,
          environmentId: thread.environmentId,
          threadId: thread.threadId,
        });
    };
    return (
      <div className="decide">
        <button
          className="deny"
          disabled={approval.status !== "ready"}
          onClick={() => decide("decline")}
        >
          {state.labels.decline}
        </button>
        <button
          className="allow"
          disabled={approval.status !== "ready"}
          onClick={() => decide("accept")}
        >
          {state.labels.approve}
        </button>
      </div>
    );
  };
  if (selected)
    return (
      <>
        <Trail title={selected.name} back={back} zh={zh}>
          <span className={selected.tone === "working" ? "blue" : "gold"}>{status(selected)}</span>
        </Trail>
        <div className="flex">
          <Avatar job={selected} motion={motion} />
          <b className="cut">{selected.title}</b>
        </div>
        {selected.thread?.approval && <div className="msg">{selected.thread.approval.detail}</div>}
        <div className="actionBar">{buttons(selected)}</div>
      </>
    );
  return (
    <div className="workList">
      {jobs.map((job) => (
        <div className={"jobLine" + (job.tone === "approval" ? " awaiting" : "")} key={job.id}>
          <button className="jobLink" onClick={() => view(job.id)} aria-label={job.title}>
            <Avatar job={job} motion={motion} />
            <span className="col grow">
              <b className="cut">{job.title}</b>
              {[job.name !== job.title ? job.name : null, job.project].filter(Boolean).length >
                0 && (
                <small className="cut">
                  {[job.name !== job.title ? job.name : null, job.project]
                    .filter(Boolean)
                    .join(" · ")}
                </small>
              )}
            </span>
          </button>
          {job.tone === "working" ? (
            <button className="doing" tabIndex={-1} onClick={() => view(job.id)}>
              <Dots />
              {status(job)}
            </button>
          ) : (
            <>
              <span className="waitLabel">{status(job)}</span>
              {buttons(job)}
            </>
          )}
        </div>
      ))}
    </div>
  );
}
type Tab = "work" | "devices" | "quota";
function targetsOf(live: Live | undefined): DropTarget[] {
  if (!live) return [];
  return [
    ...live.devices
      .filter((d) => d.receive)
      .map((d): DropTarget => ({
        target: d.cloud ? "cloud" : "device",
        targetId: d.id,
        name: d.name,
      })),
    ...live.bots.map((bot): DropTarget => ({
      target: "bot",
      targetId: bot.id,
      name: bot.name,
      avatar: bot.avatar,
    })),
  ];
}

export function Island({ state, metrics }: Page) {
  const camera = metrics.hasNotch;
  const zh = state.locale?.startsWith("zh") ?? true;
  const {
    open,
    enter,
    leave,
    forceOpen,
    collapse,
    state: hover,
  } = useHoverMachine({ hoverDelayMs: 330, collapseDelayMs: 260 });
  const over = hover.phase === "opening" || hover.phase === "open";
  const [tab, select] = useState<Tab>("work");
  const [detail, setDetail] = useState("");
  const [deviceId, setDeviceId] = useState("");
  const [direction, slide] = useState(1);
  const content = useRef<HTMLDivElement>(null);
  const compact = useRef<HTMLButtonElement>(null);
  const [drag, dragging] = useState(false);
  const [target, point] = useState("");
  const panel = useRef<HTMLDivElement>(null);
  const [height, resize] = useState(120);
  const { live } = state;
  const { drop, error } = useDropQueue(live);
  const transfer = live?.transfer;
  const jobs = jobsOf(state);
  const first = jobs[0];
  const count = jobs.length + state.moreCount;
  const waiting = jobs.filter((j) => j.tone !== "working" && j.tone === first?.tone);
  const pending = waiting.length > 0;
  const label = first?.tone === "input" ? (zh ? "待回复" : "Reply") : zh ? "待批准" : "Review";
  const alert = waiting.length > 1 ? waiting.length + (zh ? " 项" : " ") + label : label;
  const total = zh ? count + " 个任务运行中" : count + " running";
  const user = live?.user;
  const agents = (state.agents ?? [])
    .filter((a) => a.windows.length || a.balance)
    .toSorted(
      (a, b) =>
        Math.max(0, ...b.windows.map((w) => w.used)) - Math.max(0, ...a.windows.map((w) => w.used)),
    );
  const notice = error
    ? zh
      ? "文件读取失败"
      : "File read failed"
    : transfer
      ? transfer.status === "done"
        ? zh
          ? "已发送"
          : "Sent"
        : transfer.status === "failed"
          ? zh
            ? "发送失败"
            : "Failed"
          : transfer.status === "reading"
            ? zh
              ? "读取中"
              : "Reading"
            : transfer.progress + "%"
      : live?.notice;

  const event = !!notice && !pending;
  const machine = live?.devices.find((d) => d.id === deviceId) ?? live?.devices[0];
  const device = tab === "devices" && !pending && !event ? machine : undefined;
  const quota = tab === "quota" && !pending && !event ? agents[0] : undefined;
  const windowLeft = quota ? peak(quota) : undefined;
  const left = windowLeft ? Math.round(100 - windowLeft.used) : undefined;
  const summary = !device && !quota && !event;

  const wing = pending
    ? 162
    : device
      ? 139
      : quota || event
        ? 124
        : count > 1
          ? 136
          : first
            ? 176
            : 110;
  const width = camera
    ? Math.min(612, metrics.cameraWidth + wing * 2)
    : event
      ? transfer
        ? 256
        : 222
      : device
        ? device.cloud
          ? 268
          : 218
        : quota
          ? 196
          : pending
            ? Math.min(
                322,
                164 +
                  Array.from(first?.title ?? "").length * 13 +
                  (first?.bot ? 12 : 0) +
                  (waiting.length > 1 ? 22 : 0),
              )
            : count > 1
              ? count === 2
                ? 202
                : 222
              : first
                ? 212
                : user
                  ? 164
                  : 84;
  const key = summary ? (pending ? "approve-" : "work-") + jobs.map((j) => j.id).join("-") : "";
  const top = camera ? 0 : metrics.capsuleTop;
  const bar = camera ? metrics.barHeight : 0;
  const compactHeight = Math.max(36, bar + 1);
  const visible = open || drag;

  const go = (next: Tab) => {
    const order = ["devices", "work", "quota"];
    slide(order.indexOf(next) > order.indexOf(tab) ? 1 : -1);
    select(next);
    setDetail("");
  };
  const view = (id: string) => {
    if (tab === "devices") setDeviceId(id);
    slide(1);
    setDetail(id);
  };
  const back = () => {
    slide(-1);
    setDetail("");
  };
  // After the last review resolves, briefly show the empty state before folding.
  const reviewing = useRef(false);
  const busy = !!first;
  useEffect(() => {
    if (!visible || drag || tab !== "work" || busy) {
      reviewing.current = visible && !drag && tab === "work" && pending;
      return;
    }
    if (!reviewing.current) return;
    const timeout = window.setTimeout(() => {
      collapse();
      window.notch.hit(false);
    }, 1450);
    return () => window.clearTimeout(timeout);
  }, [visible, drag, tab, busy, pending, collapse]);
  const previous = useRef({ visible, key, tab, detail });
  useLayoutEffect(() => {
    const last = previous.current;
    previous.current = { visible, key, tab, detail };
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const easing = "cubic-bezier(.22,1,.36,1)";
    if (visible && last.visible && (last.tab !== tab || last.detail !== detail)) {
      content.current?.animate(
        [
          { opacity: 0.35, transform: "translateX(" + direction * 9 + "px)" },
          { opacity: 1, transform: "translateX(0)" },
        ],
        { duration: 200, easing },
      );
    }
    if (!visible && key && last.key !== key) {
      for (const item of Array.from(compact.current?.children ?? []))
        item.animate(
          [
            { opacity: 0, transform: "translateY(3px) scale(.92)" },
            { opacity: 1, transform: "none" },
          ],
          { duration: 260, easing },
        );
    }
  }, [visible, key, tab, detail, direction]);
  const style = {
    "--bar": bar + "px",
    "--camera": metrics.cameraWidth + "px",
    "--gap": top + "px",
    "--compact": width + "px",
    "--short": compactHeight + "px",
    "--usable": metrics.viewportHeight - top - bar - 105 + "px",
    height: visible ? height : compactHeight,
  } as CSSProperties;
  useLayoutEffect(() => {
    const node = panel.current;
    if (!node) return;
    const measure = () => resize(node.offsetHeight);
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    measure();
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!visible || (tab !== "devices" && !drag)) return;
    window.notch.act({ type: "observe", active: true });
    return () => window.notch.act({ type: "observe", active: false });
  }, [visible, tab, drag]);
  useEffect(() => () => window.notch.hit(false), []);
  const ready = !!live && !visible && !over;
  useEffect(() => {
    if (ready) window.notch.dropZone(Math.min(width, metrics.viewportWidth), top, compactHeight);
  }, [ready, width, top, compactHeight, metrics.viewportWidth]);
  const start = () => {
    if (!open) {
      setDetail("");
      if (pending) select("work");
    }
    window.notch.hit(true);
    enter();
  };
  const stop = () => {
    window.notch.hit(false);
    leave();
  };
  const files = (e: DragEvent) => e.dataTransfer.types.includes("Files");
  const finish = () => {
    dragging(false);
    point("");
    stop();
  };

  const targets = drag ? targetsOf(live) : [];
  const tabs = [zh ? "设备" : "Devices", zh ? "工作中" : "Working", zh ? "额度" : "Usage"];
  return (
    <div className={over || drag ? "pacIsland overIsland" : "pacIsland"}>
      <div className={camera ? "camera" : "floating"}>
        <div
          style={style}
          className={visible ? "stage" : "stage fold"}
          onMouseEnter={start}
          onMouseLeave={stop}
          onDragEnter={(event) => {
            if (files(event)) {
              event.preventDefault();
              dragging(true);
              start();
            }
          }}
          onDragOver={(event) => {
            if (files(event)) {
              event.preventDefault();
              event.dataTransfer.dropEffect = "copy";
            }
          }}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) finish();
          }}
          onDrop={(event) => {
            event.preventDefault();
            finish();
          }}
        >
          <div className="halo" />
          <div className="clip">
            <button
              ref={compact}
              data-identity={key}
              className={
                "compact" +
                (summary ? " identity" : "") +
                (summary && first ? " hasTask" : "") +
                (pending ? " awaiting" : "")
              }
              aria-description={
                summary
                  ? first
                    ? [first.name, first.title, pending ? alert : total].join(" · ")
                    : user
                      ? user.name + " · PAC"
                      : "PAC"
                  : undefined
              }
              inert={visible}
              onClick={forceOpen}
              aria-label={zh ? "展开灵动岛" : "Expand"}
            >
              <span className="wing">
                {event ? (
                  <>
                    {transfer?.status === "done" ? (
                      <Check size={16} className="green" />
                    ) : error || transfer?.status === "failed" ? (
                      <CircleAlert size={15} />
                    ) : transfer ? (
                      <Send size={15} />
                    ) : (
                      <Bell size={15} className="cyan" />
                    )}
                    <span className="cut">{transfer?.name ?? notice}</span>
                  </>
                ) : device ? (
                  <>
                    {device.cloud ? <Cloud size={16} /> : <Monitor size={16} />}
                    <span className="cut">{device.name}</span>
                  </>
                ) : quota ? (
                  <>
                    {left !== undefined && <Ring left={left} size={19} gold />}
                    <span className="cut">{quota.name}</span>
                  </>
                ) : first ? (
                  <>
                    <Pile jobs={pending ? [first] : jobs} motion={!visible} />
                    {pending && !camera && <span className="requester cut">{first.name}</span>}
                    {(pending || count === 1 || !camera) && (
                      <span className="taskTitle cut">
                        {pending || count === 1 ? first.title : total}
                      </span>
                    )}
                  </>
                ) : user ? (
                  <>
                    <span className="accountImage">
                      {user.avatar ? (
                        <img src={user.avatar} alt="" />
                      ) : (
                        Array.from(user.name)[0]?.toLocaleUpperCase()
                      )}
                    </span>
                    <span className="accountName cut">{user.name}</span>
                  </>
                ) : camera ? (
                  "PAC"
                ) : null}
              </span>
              <span className="wing">
                {event ? (
                  <>
                    {transfer?.status === "sending" && (
                      <span className="track cyan">
                        <i style={{ width: transfer.progress + "%" }} />
                      </span>
                    )}
                    {transfer && <small data-percent="">{notice}</small>}
                  </>
                ) : device ? (
                  device.online && device.cloud && live?.telemetry?.cpu.length ? (
                    <>
                      <Curve values={live.telemetry.cpu} small />
                      <small>CPU {Math.round(live.telemetry.cpu.at(-1)!)}%</small>
                    </>
                  ) : (
                    <span className={device.online ? "tag green" : "tag dim"}>
                      <i className="dot" />
                      {device.online ? (zh ? "在线" : "Online") : zh ? "离线" : "Offline"}
                    </span>
                  )
                ) : quota ? (
                  <span className="gold cut">
                    {left !== undefined ? remaining(left, zh) : quota.balance}
                  </span>
                ) : pending ? (
                  <>
                    {camera && <span className="requester cut">{first?.name}</span>}
                    <span className="pendingText">{alert}</span>
                  </>
                ) : first ? (
                  <>
                    {camera && count > 1 && <span className="taskTitle cut">{total}</span>}
                    <Dots />
                  </>
                ) : (
                  <Logo />
                )}
              </span>
            </button>
            <div className="panel" ref={panel} inert={!visible}>
              <header className="flex">
                <nav className="strip nav" aria-label={zh ? "页面" : "Pages"}>
                  <button
                    className={tab === "devices" ? "glyph active" : "glyph"}
                    aria-pressed={tab === "devices"}
                    aria-label={tabs[0]}
                    onClick={() => go("devices")}
                  >
                    <Monitor size={16} />
                  </button>
                  <button
                    className={
                      "workSwitch" + (tab === "work" ? " active" : "") + (!first ? " idle" : "")
                    }
                    aria-label={tabs[1]}
                    aria-pressed={tab === "work"}
                    onClick={() => go("work")}
                  >
                    {first ? (
                      <>
                        <Pile jobs={pending ? waiting : jobs} motion={visible} small />
                        {pending ? (
                          <span className="pendingText">{alert}</span>
                        ) : (
                          <>
                            {tabs[1]}
                            {count > 1 && <b>{count}</b>}
                          </>
                        )}
                      </>
                    ) : (
                      <Logo />
                    )}
                  </button>
                  <button
                    className={tab === "quota" ? "glyph active" : "glyph"}
                    aria-pressed={tab === "quota"}
                    aria-label={tabs[2]}
                    onClick={() => go("quota")}
                  >
                    <ChartPie size={16} />
                  </button>
                </nav>
              </header>
              <div className="scroll" key={drag ? "drop" : tab + detail}>
                <div className="content" ref={content}>
                  {drag ? (
                    <>
                      <Trail
                        title={zh ? "拖到目标上松开" : "Drop on a destination"}
                        back={finish}
                        zh={zh}
                      />
                      {(["devices", "bot"] as const).map((group) => {
                        const items = targets.filter((t) =>
                          group === "bot" ? t.target === "bot" : t.target !== "bot",
                        );
                        return items.length ? (
                          <div className="dest" key={group}>
                            <small>{group === "bot" ? "Bot" : tabs[0]}</small>
                            {items.map((to) => (
                              <button
                                className={
                                  target === to.target + to.targetId ? "target hot" : "target"
                                }
                                key={to.target + to.targetId}
                                onDragOver={(event) => {
                                  event.preventDefault();
                                  point(to.target + to.targetId);
                                }}
                                onDrop={(event) => {
                                  event.preventDefault();
                                  drop(Array.from(event.dataTransfer.files), to);
                                }}
                              >
                                {to.target === "bot" ? (
                                  <Avatar job={to} />
                                ) : to.target === "cloud" ? (
                                  <Cloud size={22} />
                                ) : (
                                  <Monitor size={22} />
                                )}
                                <span className="cut">{to.name}</span>
                              </button>
                            ))}
                          </div>
                        ) : null;
                      })}
                      {!targets.length && (
                        <div className="resting">
                          {zh ? "暂无可接收文件的设备或 Bot" : "No available destinations"}
                        </div>
                      )}
                    </>
                  ) : tab === "work" ? (
                    <Work
                      jobs={jobs}
                      motion={visible}
                      state={state}
                      zh={zh}
                      selected={jobs.find((j) => j.id === detail)}
                      view={view}
                      back={back}
                    />
                  ) : tab === "devices" ? (
                    <Devices
                      live={live}
                      zh={zh}
                      selected={live?.devices.find((d) => d.id === detail)}
                      view={view}
                      back={back}
                    />
                  ) : (
                    <Quotas
                      agents={agents}
                      state={state}
                      zh={zh}
                      selected={agents.find((a) => a.key === detail)}
                      view={view}
                      back={back}
                    />
                  )}
                  {!drag && notice && (
                    <div className="slot">
                      <span className="cut">{transfer?.name}</span>
                      {notice}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
