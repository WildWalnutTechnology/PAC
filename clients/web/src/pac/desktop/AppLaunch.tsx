
import type { ReactNode } from "react";

import { useMediaQuery } from "~/hooks/useMediaQuery";
import { cn } from "~/lib/utils";

import type { DesktopEntryKind } from "./desktop.logic";
import { DesktopGlyph } from "./glyphs";
import "../shell/pacLogo.css";
import "./appLaunch.css";

/**
 * The screen a window shows while its app gets ready: a small animated scene of what the app is
 * for (cells filling a sheet, lines writing a page, branches growing a mind map…), its name, and
 * what is happening now. Drawn in the theme's own colours, so it is right in light and dark mode,
 * and it fades in only after a short moment, so an app that is ready at once never flashes it.
 */
export function AppLaunchScreen(props: {
  readonly kind: DesktopEntryKind;
  readonly appId: string;
  readonly icon?: string | undefined;
  readonly title: string;
  /** What is happening now, e.g. 正在唤醒… / 正在载入…. */
  readonly stage?: string | undefined;
  readonly className?: string;
}) {

  return (
    <div
      role="status"
      aria-live="polite"
      data-pac-launch="on"
      className={cn(
        "absolute inset-0 z-10 flex flex-col items-center justify-center gap-5 bg-background p-8 text-center",
        props.className,
      )}
    >
      <div data-pac-launch-scene="" className="text-foreground">
        <LaunchScene kind={props.kind} appId={props.appId} icon={props.icon} />
      </div>
      <div className="flex flex-col items-center gap-1.5">
        <p className="text-sm font-medium text-foreground">{props.title}</p>
        <p
          key={props.stage ?? ""}
          data-pac-launch-stage=""
          className="min-h-5 text-xs text-muted-foreground"
        >
          {props.stage ?? ""}
        </p>
      </div>
      <span aria-hidden data-pac-launch-bar="">
        <span />
      </span>
    </div>
  );
}

function LaunchScene(props: {
  readonly kind: DesktopEntryKind;
  readonly appId: string;
  readonly icon?: string | undefined;
}): ReactNode {
  if (props.kind === "browser" || props.kind === "dev-browser") return <BrowserScene />;
  switch (props.appId) {
    case "pac.sheets":
      return <SheetsScene />;
    case "pac.docs":
      return <DocsScene />;
    case "pac.board":
      return <BoardScene />;
    case "pac.paper":
      return <PaperScene />;
    case "pac.calendar":
      return <CalendarScene />;
  }
  return <GlyphScene kind={props.kind} appId={props.appId} icon={props.icon} />;
}

/** Shared frame: 96×96, strokes in the text colour, accents in the logo's three colours. */
function Scene(props: { readonly name: string; readonly children: ReactNode }) {
  return (
    <svg
      aria-hidden
      data-scene={props.name}
      width={96}
      height={96}
      viewBox="0 0 96 96"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {props.children}
    </svg>
  );
}

const ACCENTS = ["var(--pac-launch-a)", "var(--pac-launch-b)", "var(--pac-launch-c)"] as const;
const accent = (index: number) => ACCENTS[index % ACCENTS.length]!;

/** 表格: a sheet whose cells fill one after another, the selection walking across. */
function SheetsScene() {
  const cells: Array<{ x: number; y: number; i: number }> = [];
  for (let row = 0; row < 4; row++)
    for (let col = 0; col < 4; col++)
      cells.push({ x: 16 + col * 16, y: 22 + row * 14, i: row * 4 + col });
  return (
    <Scene name="sheets">
      <rect x={14} y={16} width={68} height={64} rx={6} opacity={0.35} />
      {cells.map((cell) => (
        <rect
          key={cell.i}
          data-cell=""
          x={cell.x + 1}
          y={cell.y + 1}
          width={13}
          height={11}
          rx={2}
          stroke="none"
          fill={accent(cell.i % 3)}
          style={{ animationDelay: `${(cell.i % 16) * 0.09}s` }}
        />
      ))}
      <rect data-select="" x={16} y={22} width={15} height={13} rx={2.5} strokeWidth={2} />
    </Scene>
  );
}

/** 文档: a page that writes itself, line by line, with a blinking caret. */
function DocsScene() {
  const lines = [44, 52, 38, 48, 30];
  return (
    <Scene name="docs">
      <path
        d="M24 12h34l14 14v58a4 4 0 0 1-4 4H24a4 4 0 0 1-4-4V16a4 4 0 0 1 4-4Z"
        opacity={0.35}
      />
      <path d="M58 12v14h14" opacity={0.35} />
      {lines.map((width, index) => (
        <line
          key={`line-${36 + index * 10}`}
          data-line=""
          x1={28}
          x2={28 + width * (index === 0 ? 0.7 : 0.8)}
          y1={36 + index * 10}
          y2={36 + index * 10}
          stroke={index === 0 ? accent(0) : "currentColor"}
          strokeWidth={index === 0 ? 3 : 2}
          style={{ animationDelay: `${index * 0.32}s` }}
        />
      ))}
      <line data-caret="" x1={30} x2={30} y1={76} y2={84} strokeWidth={2} />
    </Scene>
  );
}

/** 画板: a centre topic, branches growing out of it, ideas popping at their ends. */
function BoardScene() {
  const ends = [
    { x: 18, y: 24 },
    { x: 78, y: 22 },
    { x: 80, y: 72 },
    { x: 16, y: 70 },
  ];
  return (
    <Scene name="board">
      {ends.map((end, index) => (
        <path
          key={`branch-${end.x}-${end.y}`}
          data-branch=""
          pathLength={1}
          d={`M48 48 C ${48 + (end.x - 48) * 0.2} ${end.y}, ${48 + (end.x - 48) * 0.6} ${end.y}, ${end.x} ${end.y}`}
          style={{ animationDelay: `${index * 0.22}s` }}
        />
      ))}
      {ends.map((end, index) => (
        <circle
          key={`node-${end.x}-${end.y}`}
          data-node=""
          cx={end.x}
          cy={end.y}
          r={5}
          stroke="none"
          fill={accent(index)}
          style={{
            animationDelay: `${0.35 + index * 0.22}s`,
            transformOrigin: `${end.x}px ${end.y}px`,
          }}
        />
      ))}
      <rect
        data-core=""
        x={36}
        y={41}
        width={24}
        height={14}
        rx={7}
        fill="var(--background)"
        strokeWidth={2}
      />
    </Scene>
  );
}

/** Paper Design: an artboard where a pen draws a curve and shapes snap in. */
function PaperScene() {
  return (
    <Scene name="paper">
      <rect x={14} y={16} width={68} height={60} rx={5} opacity={0.35} strokeDasharray="3 4" />
      <path
        data-stroke=""
        pathLength={1}
        d="M22 62 C 34 30, 50 74, 60 44 S 76 30, 76 30"
        stroke={accent(2)}
        strokeWidth={2.4}
      />
      <rect
        data-shape=""
        x={24}
        y={24}
        width={16}
        height={12}
        rx={3}
        fill={accent(0)}
        stroke="none"
        style={{ animationDelay: "0.5s", transformOrigin: "32px 30px" }}
      />
      <circle
        data-shape=""
        cx={66}
        cy={62}
        r={7}
        fill={accent(1)}
        stroke="none"
        style={{ animationDelay: "0.8s", transformOrigin: "66px 62px" }}
      />
      <g data-pen="">
        <path d="M70 76 l10 -10 l4 4 l-10 10 l-5 1 Z" fill="var(--background)" />
      </g>
    </Scene>
  );
}

/** 日历: a month grid where today's ring hops from day to day. */
function CalendarScene() {
  const days: Array<{ x: number; y: number }> = [];
  for (let row = 0; row < 3; row++)
    for (let col = 0; col < 5; col++) days.push({ x: 26 + col * 11, y: 46 + row * 11 });
  const hops = [6, 8, 12, 2];
  return (
    <Scene name="calendar">
      <rect x={14} y={20} width={68} height={62} rx={8} opacity={0.35} />
      <path d="M14 34h68" opacity={0.35} />
      <path d="M32 14v12M64 14v12" />
      {days.map((day) => (
        <circle
          key={`day-${day.x}-${day.y}`}
          cx={day.x}
          cy={day.y}
          r={1.6}
          fill="currentColor"
          stroke="none"
          opacity={0.45}
        />
      ))}
      {hops.map((dayIndex, index) => (
        <circle
          key={`hop-${dayIndex}`}
          data-hop=""
          cx={days[dayIndex]!.x}
          cy={days[dayIndex]!.y}
          r={5}
          stroke={accent(index)}
          strokeWidth={2}
          style={{
            animationDelay: `${index * 0.5}s`,
            transformOrigin: `${days[dayIndex]!.x}px ${days[dayIndex]!.y}px`,
          }}
        />
      ))}
    </Scene>
  );
}

function mountCorollaGleam(canvas: HTMLCanvasElement) {
  let disposed = false;
  let stop: (() => void) | undefined;
  // Skip shader compilation if the first picture arrives before the cover fades in.
  const start = setTimeout(() => {
    void import("./corollaGleam")
      .then(({ animateCorollaGleam }) => {
        if (!disposed) stop = animateCorollaGleam(canvas);
      })
      .catch(() => {
        // The poster stays visible if the optional animation chunk is unavailable.
      });
  }, 140);
  return () => {
    disposed = true;
    clearTimeout(start);
    stop?.();
  };
}

export function ComputerLaunchScreen(props: {
  readonly label: string;
  readonly previewOnly: boolean;
}) {
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");

  return (
    <div
      role="status"
      data-pac-launch="computer"
      className="absolute inset-0 z-10 flex flex-col items-center overflow-hidden bg-black text-center text-white"
    >
      <div aria-hidden data-pac-corolla="" className="absolute bottom-0 w-full">
        {!reduced && !props.previewOnly && (
          <canvas ref={mountCorollaGleam} className="block size-full" />
        )}
      </div>
      <p
        key={props.label}
        data-pac-launch-stage=""
        className="pointer-events-none relative grid min-h-min max-w-full place-items-center px-4 font-medium text-balance wrap-anywhere"
      >
        {props.label}
      </p>
    </div>
  );
}

/** 远程浏览器: a globe turning. */
function BrowserScene() {
  return (
    <Scene name="browser">
      <circle cx={48} cy={48} r={30} />
      <path d="M18 48h60M22 34h52M22 62h52" opacity={0.4} />
      <ellipse
        data-meridian=""
        cx={48}
        cy={48}
        rx={14}
        ry={30}
        stroke={accent(2)}
        strokeWidth={2}
      />
      <ellipse
        data-meridian=""
        cx={48}
        cy={48}
        rx={14}
        ry={30}
        stroke={accent(0)}
        strokeWidth={2}
        style={{ animationDelay: "-1.2s" }}
      />
    </Scene>
  );
}

/** Any other app: its own icon with light orbiting it. */
function GlyphScene(props: {
  readonly kind: DesktopEntryKind;
  readonly appId: string;
  readonly icon?: string | undefined;
}) {
  return (
    <div className="relative size-24" data-scene="glyph">
      <svg
        aria-hidden
        width={96}
        height={96}
        viewBox="0 0 96 96"
        fill="none"
        className="absolute inset-0"
      >
        <circle
          cx={48}
          cy={48}
          r={40}
          stroke="currentColor"
          strokeOpacity={0.12}
          strokeWidth={1.7}
        />
        <g data-orbit="">
          <circle cx={48} cy={8} r={3.5} fill={accent(0)} />
          <circle cx={82.6} cy={68} r={3.5} fill={accent(1)} />
          <circle cx={13.4} cy={68} r={3.5} fill={accent(2)} />
        </g>
      </svg>
      <span
        data-glyph=""
        className="absolute inset-[22px] flex items-center justify-center rounded-2xl border border-foreground/12 bg-card has-[[data-pac-app-icon]]:border-0 has-[[data-pac-app-icon]]:bg-transparent"
      >
        <DesktopGlyph
          kind={props.kind}
          appId={props.appId}
          icon={props.icon}
          size={24}
          artworkSize={52}
        />
      </span>
    </div>
  );
}
