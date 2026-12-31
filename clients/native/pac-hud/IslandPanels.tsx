import { useEffect, useId, useState, type ReactNode } from "react";
import { ChevronLeft, Maximize2, Monitor, MousePointer2 } from "lucide-react";
import { BotAvatar, spiritOf } from "@pac/mascot";
import type { DesktopNotchState, HudAgent } from "@t3tools/pac-bridge";
import { agentArtwork } from "./vendor/agent-artwork";
import { HUDArtwork } from "./vendor/HUDArtwork";

// Same strokes as PAC App's shell/logoMask. The sandbox has no access to the main renderer.
export const PAC_LOGO_VIEW_BOX = "30 47 1117 424";

export const PAC_LOGO_PATHS = [
  "M55,446 L55,232 C55,130 140,72 232,72 C292,72 336,100 362,132",
  "M150,315 C190,345 222,357 258,357 C340,357 392,300 452,228 C512,158 560,96 620,96 C688,96 732,160 780,215 C840,282 900,371 1000,371 C1060,371 1100,346 1122,315",
  "M648,336 C700,300 740,260 780,215 C840,150 900,72 1000,72 C1056,72 1100,96 1122,124",
];

type Live = NonNullable<DesktopNotchState["live"]>;
export type Device = Live["devices"][number];
type Samples = NonNullable<Live["telemetry"]>;

export function Avatar({
  job,
  size = 20,
  motion = false,
}: {
  job: { name: string; avatar?: string; provider?: string; bot?: Live["runs"][number] };
  size?: number;
  motion?: boolean;
}) {
  const { bot } = job;
  const avatar = bot?.avatar ?? job.avatar;
  const isPacli = job.provider?.trim().toLowerCase() === "pacli";
  const art = !isPacli && job.provider ? agentArtwork(job.provider) : null;
  return (
    <span className="avatar" aria-label={job.name}>
      {isPacli ? (
        <svg
          role="img"
          aria-label={job.provider}
          viewBox="-90 -240 1360 1000"
          fill="none"
          width={size}
          height={size}
          style={{ width: size, height: size, color: "#fff", flexShrink: 0, display: "block" }}
        >
          {PAC_LOGO_PATHS.map((d) => (
            <path
              key={d}
              d={d}
              stroke="currentColor"
              strokeWidth={96}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ))}
        </svg>
      ) : art && !art.template ? (
        <img alt="" draggable={false} className={"brand " + art.file} src={art.url} />
      ) : job.provider ? (
        <HUDArtwork source={job.provider} size={size} />
      ) : avatar?.startsWith("data:image/") ? (
        <img className="brand beret" alt="" draggable={false} src={avatar} />
      ) : bot ||
        avatar?.startsWith("cast:") ||
        avatar?.startsWith("portrait:") ||
        spiritOf(avatar) ? (
        <BotAvatar
          bot={bot ?? { botId: job.name, name: job.name, avatar }}
          state={!bot ? "idle" : bot.waiting === "working" ? (bot.pose ?? "running") : "needYou"}
          size={size}
          theme="dark"
          motion={motion}
          interactive={false}
          idleTricks={false}
          syncKey={bot?.id}
        />
      ) : (
        Array.from(job.name)[0]
      )}
    </span>
  );
}

export function Trail({
  back,
  title,
  children,
  zh,
}: {
  back: () => void;
  title: string;
  children?: ReactNode;
  zh: boolean;
}) {
  return (
    <div className="trail">
      <button className="glyph" onClick={back} aria-label={zh ? "返回" : "Back"}>
        <ChevronLeft size={16} />
      </button>
      <b className="grow cut">{title}</b>
      {children}
    </div>
  );
}

export function Curve({
  values,
  small = false,
  max = 100,
}: {
  values: readonly number[];
  small?: boolean;
  max?: number;
}) {
  const id = useId();
  const w = small ? 145 : 210,
    h = small ? 52 : 48;
  const path =
    values
      .map(
        (v, i) =>
          (i ? "L" : "M") +
          (values.length === 1 ? w - 1 : (i * w) / (values.length - 1)) +
          " " +
          (h - 2 - Math.min(1, Math.max(0, v / max)) * (small ? 46 : 42)).toFixed(2),
      )
      .join(" ") + (values.length === 1 ? "h1" : "");
  if (!values.length) return null;
  return (
    <svg
      width={small ? 56 : undefined}
      height={small ? 21 : undefined}
      viewBox={small ? "0 0 146 52" : "0 0 210 48"}
      className={small ? "cyan" : undefined}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={id} x2="0%" y2="100%">
          <stop stopColor="currentColor" stopOpacity=".36" />
          <stop offset="1" stopColor="currentColor" stopOpacity=".02" />
        </linearGradient>
      </defs>
      {values.length > 1 && <path fill={"url(#" + id + ")"} d={path + "L" + w + " " + h + "H0Z"} />}
      <path
        stroke="currentColor"
        strokeWidth={small ? 1.6 : 1.5}
        vectorEffect={small ? undefined : "non-scaling-stroke"}
        strokeLinecap="round"
        fill="none"
        d={path}
      />
    </svg>
  );
}
function Overview({
  data,
  view,
  zh,
  footer,
}: {
  data: Samples;
  view: () => void;
  zh: boolean;
  footer?: ReactNode;
}) {
  const picture = (
    <span className="deskShot">
      {data.preview ? (
        <img alt={zh ? "云电脑桌面" : "Cloud desktop"} draggable={false} src={data.preview} />
      ) : (
        <Monitor size={20} aria-hidden />
      )}
    </span>
  );
  const latency = data.latencyMs ?? [];
  const ms = latency.at(-1);
  const metrics = [
    ["CPU", data.cpu, "blue"],
    [zh ? "内存" : "RAM", data.memory, "cyan"],
  ] as const;
  const plots = (
    <div className="waveList">
      <div className="wave latency">
        <span>
          <small>{zh ? "延迟" : "Latency"}</small>
          <b>
            {ms === undefined ? (
              "—"
            ) : (
              <>
                {ms}
                <small> ms</small>
              </>
            )}
          </b>
        </span>
        {ms === undefined ? (
          <small>
            <MeasuringLatency zh={zh} />
          </small>
        ) : (
          <Curve values={latency} max={Math.max(50, Math.ceil(Math.max(...latency) / 50) * 50)} />
        )}
      </div>
      {metrics.map(
        ([name, values, ink]) =>
          values.length > 0 && (
            <div key={name} className="wave" style={{ color: "var(--" + ink + ")" }}>
              <span>
                <small>{name}</small>
                <b>{Math.round(values.at(-1)!)}%</b>
              </span>
              <Curve values={values} />
            </div>
          ),
      )}
    </div>
  );
  if (footer)
    return (
      <>
        <div className="bigDesktop">{picture}</div>
        {footer}
        {plots}
      </>
    );
  return (
    <div className="overview">
      <button className="deskLink" onClick={view}>
        {picture}
        <span className="deskHint">
          <Maximize2 size={15} />
          {zh ? "查看桌面" : "View desktop"}
        </span>
      </button>
      {plots}
    </div>
  );
}
function MeasuringLatency({ zh }: { zh: boolean }) {
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setExpired(true), 5000);
    return () => window.clearTimeout(timer);
  }, []);
  if (expired) return zh ? "暂不可用" : "Unavailable";
  return zh ? "测量中…" : "Measuring…";
}

export function Devices({
  live,
  zh,
  selected,
  view,
  back,
}: {
  live: Live | undefined;
  zh: boolean;
  selected: Device | undefined;
  view: (id: string) => void;
  back: () => void;
}) {
  if (!live?.devices.length)
    return <div className="resting">{zh ? "暂无已连接设备" : "No connected devices"}</div>;
  const openDevice = (d: Device) => {
    window.notch.act({ type: "device", scope: live.scope, id: d.id });
  };
  const control = (d: Device) =>
    d.control && (
      <button className="deskControl" onClick={() => openDevice(d)}>
        <MousePointer2 size={14} />
        {zh ? "控制" : "Control"}
      </button>
    );
  const status = (d: Device) => {
    if (!d.online) return zh ? "离线" : "Offline";
    return zh ? "在线" : "Online";
  };
  const samples = live.telemetry ?? { cpu: [], memory: [] };
  const title = (d: Device) => (
    <span className="deviceTitle">
      <i className={d.online ? "dot green" : "dot dim"} />
      <b className="cut">{d.name}</b>
      <small>{status(d)}</small>
    </span>
  );
  if (selected)
    return (
      <>
        <Trail title={selected.name} zh={zh} back={back}>
          <span className={selected.online ? "green" : "dim"}>{status(selected)}</span>
        </Trail>
        {selected.online && selected.cloud ? (
          <Overview
            data={samples}
            view={back}
            zh={zh}
            footer={
              <div className="deskFooter">
                <small>{zh ? "云电脑" : "Cloud computer"}</small>
                {control(selected)}
              </div>
            }
          />
        ) : (
          <div className="deskFooter">
            {title(selected)}
            {control(selected)}
          </div>
        )}
      </>
    );
  return (
    <ul className="deviceBoard">
      {live.devices
        .toSorted(
          (a, b) => Number(b.cloud) - Number(a.cloud) || Number(b.online) - Number(a.online),
        )
        .map((d) =>
          d.cloud && d.online ? (
            <li className="cloudSection" key={d.id}>
              <div className="machineHead">
                {title(d)}
                {control(d)}
              </div>
              <Overview data={samples} zh={zh} view={() => openDevice(d)} />
            </li>
          ) : (
            <li className="remoteLine" key={d.id}>
              <button className="remoteOpen" onClick={() => view(d.id)}>
                {title(d)}
              </button>
              {control(d)}
            </li>
          ),
        )}
    </ul>
  );
}

export function Ring({
  left,
  size = 24,
  gold = false,
}: {
  left: number;
  size?: number;
  gold?: boolean;
}) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <circle cx="16" cy="16" r="13" fill="none" stroke="#333339" strokeWidth="3.3" />
      <circle
        cx="16"
        cy="16"
        r="13"
        fill="none"
        stroke={gold || left <= 20 ? "var(--gold)" : "var(--cyan)"}
        strokeLinecap="round"
        strokeWidth="3.3"
        pathLength="100"
        strokeDasharray={left + " 100"}
        transform="rotate(-90 16 16)"
      />
    </svg>
  );
}
export const peak = (a: HudAgent) => a.windows.toSorted((x, y) => y.used - x.used)[0];
export const remaining = (left: number, zh: boolean) =>
  zh ? "剩余 " + left + "%" : left + "% left";
export function Quotas({
  agents,
  zh,
  state,
  selected,
  view,
  back,
}: {
  agents: readonly HudAgent[];
  zh: boolean;
  state: DesktopNotchState;
  selected: HudAgent | undefined;
  view: (key: string) => void;
  back: () => void;
}) {
  const reset = (time?: string) => {
    if (!time || !Number.isFinite(Date.parse(time))) return "";
    const date = new Intl.DateTimeFormat(state.locale, {
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(Date.parse(time));
    return zh ? date + " 重置" : "Resets " + date;
  };
  if (!agents.length)
    return (
      <div className="resting">
        {state.terms?.unavailable ?? (zh ? "暂无额度数据" : "Usage unavailable")}
      </div>
    );
  if (selected)
    return (
      <>
        <Trail title={selected.name} back={back} zh={zh}>
          <Avatar job={selected} />
        </Trail>
        {selected.windows.map((w) => {
          const left = Math.round(100 - w.used);
          return (
            <div className="slot" key={w.id}>
              <span className="grow cut">
                {w.label} · {remaining(left, zh)}
              </span>
              <small>{reset(w.reset)}</small>
              <Ring left={left} size={26} />
            </div>
          );
        })}
        {selected.balance && (
          <div className="slot">
            <span className="grow">{state.terms?.balance}</span>
            {selected.balance}
          </div>
        )}
      </>
    );
  return agents.map((a) => {
    const w = peak(a),
      left = w ? Math.round(100 - w.used) : undefined;
    return (
      <button className="entry" key={a.key} onClick={() => view(a.key)}>
        <Avatar job={a} />
        <span className="col grow">
          <b className="cut">{[a.name, w?.label].filter(Boolean).join(" · ")}</b>
          <small className="cut">{reset(w?.reset) || a.computer}</small>
        </span>
        <small className="expense cut">{a.balance || (w?.reset ? a.computer : null)}</small>
        {left !== undefined && (
          <>
            <span className={"balance" + (left <= 20 ? " gold" : "")}>{remaining(left, zh)}</span>
            <Ring left={left} />
          </>
        )}
      </button>
    );
  });
}
