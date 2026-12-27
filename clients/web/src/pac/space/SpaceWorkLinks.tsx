import { useEffectEvent, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { observeResize } from "~/lib/observeResize";
import {
  assignTracks,
  workRibbon,
  pairOffsets,
  pathFor,
  ribbonDepths,
  ribbonPort,
  type WorkLinkVariant,
  type WorkRoute,
} from "./spaceWorkLinks.logic";
import type { TopicRibbon } from "./workTopics";
import "./spaceWorkLinks.css";

type HeaderAnchor = { x: number; y: number };
type Endpoint = { el: HTMLElement; y: number };
type Port = TopicRibbon & {
  topic: string;
  x: number;
  radius: number;
  startSlot: number;
  sourceRadius: number;
  depth: number;
};
type Connection = {
  id: string;
  source: Endpoint;
  lead: boolean;
  anchor: HeaderAnchor | undefined;
  targets: (Endpoint & { slot: number; port?: Port })[];
};
type View = {
  x0: number;
  x1: number;
  height: number;
  routes: (WorkRoute & { x: number; ports: Port[]; anchor: HeaderAnchor | undefined })[];
  motion: boolean;
};

function readConnections(
  stage: Element,
  people: HTMLElement,
  progress: HTMLElement,
  { top, left }: DOMRect,
  ribbons: boolean,
) {
  const middle = (el: HTMLElement, pane: HTMLElement) => {
    const box = el.getBoundingClientRect();
    return box.top + box.height / 2 - top + pane.scrollTop;
  };
  const byId = new Map<string, Connection>();
  const control = stage.querySelector<HTMLElement>("[data-lead-choose]")?.getBoundingClientRect();
  const pane = people.getBoundingClientRect();
  const anchor =
    control?.width && control.right + 12 < pane.right
      ? { x: control.right + 6 - pane.left, y: control.top + control.height / 2 - top }
      : undefined;
  const drop = people.querySelector<HTMLElement>("[data-tree-ghost]");
  for (const el of stage.querySelectorAll<HTMLElement>("[data-work-source]")) {
    const id = el.dataset.workSource!;
    const lead = !!el.closest("[data-work-lead]");
    if (!el.offsetHeight || (!lead && !people.contains(el))) continue;
    byId.set(id, {
      id,
      lead,
      anchor: lead ? anchor : undefined,
      source: { el, y: lead ? 10 : middle(drop?.dataset.treeGhost === id ? drop : el, people) },
      targets: [],
    });
  }
  if (ribbons) {
    // Measure the bar itself, so wrapping, scrolling and folding never split a join.
    const ports: Port[] = [];
    for (const el of progress.querySelectorAll<HTMLElement>("[data-topic-port]")) {
      if (!el.offsetHeight) continue;
      const rect = el.getBoundingClientRect();
      const y = rect.top + rect.height / 2 - top + progress.scrollTop;
      const links: TopicRibbon[] = JSON.parse(el.dataset.ribbons!);
      for (const link of links) {
        const owner = byId.get(link.source);
        if (!owner) continue;
        const port = {
          ...link,
          topic: el.dataset.topicPort!,
          x: rect.left - left,
          radius: rect.height / 2,
          startSlot: 0,
          sourceRadius: 0,
          depth: 0,
        };
        ports.push(port);
        owner.targets.push({ el, y, slot: 0, port });
      }
    }
    const depths = ribbonDepths(ports.map((p) => p.time));
    const connections = [...byId.values()].filter((c) => c.targets.length);
    for (const { source, targets } of connections) {
      for (const [i, target] of targets.entries()) {
        const port = target.port!;
        const { slot, radius } = ribbonPort(source.el.offsetHeight, targets.length, i);
        port.startSlot = slot;
        port.sourceRadius = radius;
        port.depth = port.time === null ? 0 : (depths.get(port.time) ?? 0);
      }
    }
    return connections;
  }
  for (const target of progress.querySelectorAll<HTMLElement>("[data-work-owners]")) {
    // A closed topic keeps its children's connections on the visible heading.
    const closed = target.closest("details[data-content-section]:not([open])");
    const el =
      closed?.querySelector<HTMLElement>(":scope > summary") ??
      target.closest<HTMLElement>("[data-topic-label]") ??
      target;
    if (!el.offsetHeight) continue;
    const ids: string[] = JSON.parse(target.dataset.workOwners!);
    const owners = ids.flatMap((id) => byId.get(id) ?? []).sort((a, b) => a.source.y - b.source.y);
    const y = middle(el.querySelector<HTMLElement>("[data-work-label]") ?? el, progress);
    const pitch = Math.min(17, (el.offsetHeight - 6) / Math.max(1, owners.length));
    for (const [i, connection] of owners.entries()) {
      connection.targets.push({
        el,
        y,
        slot: (i - (owners.length - 1) / 2) * pitch,
      });
    }
  }
  return [...byId.values()].filter((c) => c.targets.length);
}

function alignRows(connections: Connection[], panes: readonly HTMLElement[], lists: HTMLElement[]) {
  const pairs = connections.filter((c) => c.source.el.hasAttribute("data-work-session"));
  const offsets = pairOffsets(
    pairs.map(({ id, source, targets }) => ({
      id,
      y: source.y,
      first: targets[0]!.y,
      last: targets.at(-1)!.y,
    })),
  );
  const spaced: HTMLElement[] = [];
  for (const { id, source, targets } of pairs) {
    const shift = offsets.get(id);
    if (!shift) continue;
    const row = shift > 0 ? source.el : targets[0]!.el;
    const item = row.closest("li") ?? row;
    item.style.marginTop = Math.abs(shift) + "px";
    spaced.push(item);
  }

  // Measure with both lists filling the viewport so even a short list
  // accounts for the "Show more" control after it in the scroll range.
  const height = Math.max(...lists.map((el) => el.offsetHeight));
  const probe = Math.max(height, ...panes.map((pane) => pane.clientHeight));
  for (const el of lists) el.style.minHeight = probe + "px";
  const ranges = panes.map((pane) => pane.scrollHeight - pane.clientHeight);
  const longest = Math.max(...ranges);
  lists.forEach((el, i) => {
    el.style.minHeight = height + longest - ranges[i]! + "px";
  });
  return () => {
    for (const el of spaced) el.style.removeProperty("margin-top");
    for (const el of lists) el.style.removeProperty("min-height");
  };
}

function visibleRoutes(
  connections: Connection[],
  left: number,
  right: number,
  x0: number,
  x1: number,
  height: number,
  ribbons: boolean,
) {
  const snap = (y: number) => Math.floor(y) + 0.5;
  const routes = connections
    .map(({ id, lead, source, targets, anchor }) => {
      const y = snap(source.y - (lead ? 0 : left));
      const ends = targets.map((t) =>
        ribbons ? t.y - right + t.slot : snap(t.y - right) + t.slot,
      );
      return {
        id,
        y,
        ends,
        anchor,
        ports: ribbons ? targets.map((t) => t.port!) : [],
        lo: Math.min(y, ends[0]!),
        hi: Math.max(y, ends.at(-1)!),
        lane: 0,
      };
    })
    .sort((a, b) => a.y - b.y);
  // Offscreen rows still occupy their tracks, so scrolling can't swap lanes.
  const max = ribbons ? 0 : assignTracks(routes);
  const pitch = Math.min(26, (x1 - x0) / (max + 2.8));
  const visible = (y: number) => y >= 5 && y <= height - 5;
  return routes
    .filter((r) => visible(r.y) || r.ends.some(visible))
    .map((r) => ({
      ...r,
      x: snap((x0 + x1) / 2 + (r.lane - max / 2) * pitch),
    }));
}

function junction(left: boolean, right: boolean, up: boolean, down: boolean) {
  if (!left) return up ? (down ? "├" : "└") : "┌";
  if (!right) return up ? (down ? "┤" : "┘") : "┐";
  return up ? (down ? "┼" : "┴") : down ? "┬" : "─";
}

function characters(
  route: WorkRoute,
  x0: number,
  x1: number,
  x: number,
  lit: boolean,
  height: number,
) {
  const bits: ReactNode[] = [];
  function put(cx: number, y: number, char: string, hot = false) {
    if (y < -8 || y > height + 8) return;
    bits.push(
      <text
        key={bits.length}
        data-bit=""
        data-hot={hot || undefined}
        x={cx}
        y={y + 0.5}
        textAnchor="middle"
        dominantBaseline="central"
      >
        {char}
      </text>,
    );
  }
  function horizontal(a: number, b: number, y: number) {
    const length = b - a - 8;
    const n = Math.floor(length / 7);
    if (n < 1 || y < -8 || y > height + 8) return;
    bits.push(
      <text
        key={bits.length}
        data-bit=""
        x={a + 4}
        y={y + 0.5}
        dominantBaseline="central"
        textLength={length}
        lengthAdjust="spacingAndGlyphs"
      >
        {lit && n > 3 ? "=".repeat(n - 2) + "─·" : "─".repeat(n)}
      </text>,
    );
  }
  put(x0, route.y, lit ? "◆" : "·", true);
  horizontal(x0, x, route.y);
  const levels: number[] = [];
  for (const y of [route.y, ...route.ends].sort((a, b) => a - b)) {
    if (y - (levels.at(-1) ?? -Infinity) >= 8) levels.push(y);
  }
  for (const [i, y] of levels.entries()) {
    if (y >= -8 && y <= height + 8) {
      const left = Math.abs(y - route.y) < 8;
      const right = route.ends.some((end) => Math.abs(y - end) < 8);
      put(x, y, junction(left, right, i > 0, i < levels.length - 1), lit);
    }
    if (!i || y < -8) continue;
    const previous = levels[i - 1]!;
    const count = Math.max(1, Math.round((y - previous) / 13));
    const step = (y - previous) / count;
    const start = Math.max(1, Math.ceil((-8 - previous) / step));
    for (let k = start; k < count && previous + k * step <= height + 8; k++) {
      put(x, previous + k * step, "│");
    }
  }
  for (const y of route.ends) {
    horizontal(x, x1, y);
    put(x1, y, lit ? "▸" : "›", true);
  }
  return bits;
}

function Route({
  route,
  view,
  variant,
  lit,
}: {
  route: View["routes"][number];
  view: View;
  variant: Exclude<WorkLinkVariant, "light">;
  lit: boolean;
}) {
  const { x0, x1, height, motion } = view;
  const { x, y, ends } = route;
  const ascii = variant === "ascii";
  const align = variant === "align";
  const radius = Math.min(ascii ? 0 : align ? 6 : 10, (x1 - x0) / 6);
  const path = pathFor(route, x0, x1, x, radius);
  return (
    <g data-work-route={route.id} data-lit={lit || undefined}>
      <path data-bridge="" d={path} />
      <path
        data-work-wire=""
        data-gridpath={ascii || undefined}
        d={align ? pathFor(route, x0 + 5, x1 - 5, x, radius) : path}
        stroke="currentColor"
      />
      {ascii
        ? characters(route, x0, x1, x, lit, height)
        : [y, ...ends].map((cy, i) => {
            if (cy < -8 || cy > height + 8) return null;
            const cx = i ? x1 : x0;
            return (
              <text
                key={cx + ":" + cy}
                data-bit=""
                data-hot={lit || undefined}
                x={cx}
                y={cy - 1}
                textAnchor="middle"
                dominantBaseline="central"
              >
                {i ? "›" : "◇"}
              </text>
            );
          })}
      {lit && align && (
        <rect data-pin="" x={x - 1.8} y={y - 1.8} rx={0.6} width={3.6} height={3.6} />
      )}
      {lit && motion && ascii && (
        <text data-transmit="" textAnchor="middle" dominantBaseline="central">
          ░
          <animateMotion
            path={`M${x0} ${y}H${x}V${ends.at(-1)}H${x1}`}
            dur="2.6s"
            repeatCount="indefinite"
          />
        </text>
      )}
    </g>
  );
}

type TracePaths = ReadonlyMap<string, ReadonlySet<string>>;

function Ribbons({ view, paths, gradient }: { view: View; paths: TracePaths; gradient: string }) {
  // Paint individual links, not whole sessions: a single session can fan
  // out to results of different ages. Tracing lifts only the matched pairs.
  const topics = new Set<string>();
  for (const ends of paths.values())
    for (const id of ends) if (id.startsWith("topic:")) topics.add(id);
  const ribbons = view.routes.flatMap((route) => {
    const active = paths.get(route.id);
    return route.ports.map((port, i) => ({
      route,
      port,
      y: route.ends[i]!,
      linked: topics.has(port.topic) || (!!active && port.ids.some((id) => active.has(id))),
    }));
  });
  ribbons.sort((a, b) => Number(a.linked) - Number(b.linked) || a.port.depth - b.port.depth);
  const tracing = ribbons.some((r) => r.linked);
  return ribbons.map(({ route, port, y, linked }) => {
    if (route.anchor && y < 0) return null;
    const x0 = view.x0;
    const x1 = port.x;
    const start = (route.anchor?.y ?? route.y) + port.startSlot;
    const origin = route.anchor?.x ?? x0;
    const scale = 0.34 + 0.56 * port.depth;
    const sourceRadius = port.sourceRadius * scale;
    const radius = port.radius * scale;
    const d = workRibbon(x0, start, x1, y, radius, sourceRadius, origin);
    const opacity = linked ? 1 : (0.45 + 0.55 * port.depth) * (tracing ? 0.55 : 1);
    const body = linked || port.depth === 1 ? "-near" : "-body";
    return (
      <g
        key={JSON.stringify([route.id, port.topic])}
        data-work-route={route.id}
        clipPath={route.anchor ? undefined : `url(#${gradient}-pane)`}
      >
        <g data-ribbon={port.topic} data-linked={linked || undefined}>
          {/* The separation at crossings fades out before the shared join. */}
          <path
            d={d}
            fill={`url(#${gradient}-gap)`}
            stroke={`url(#${gradient}-gap)`}
            strokeWidth={Math.min(3, sourceRadius, radius)}
          />
          <g data-ribbon-ink="" style={{ opacity }}>
            <path d={d} fill={`url(#${gradient}${body})`} />
            <ellipse
              cx={origin}
              cy={start}
              rx="1.35"
              ry={sourceRadius}
              fill={`url(#${gradient}-edge)`}
            />
          </g>
        </g>
      </g>
    );
  });
}

type LinkProps = {
  paths: TracePaths;
  onTrace: (id: string | null) => void;
  variant: WorkLinkVariant;
};

// Port geometry belongs to the renderer that measured it. On a hot
// replacement remount only the SVG, preserving both panes and selection.
export function SpaceWorkLinks(props: LinkProps) {
  return <MeasuredLinks key={import.meta.hot ? import.meta.url : undefined} {...props} />;
}

function MeasuredLinks({ paths, onTrace, variant }: LinkProps) {
  const ref = useRef<SVGSVGElement>(null);
  const gradient = useId();
  const [view, setView] = useState<View | null>(null);
  const trace = useEffectEvent(onTrace);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- routes follow both panes' scroll offsets and measured row sizes.
  useLayoutEffect(() => {
    const svg = ref.current!;
    const host = svg.parentElement!;
    const stage = host.closest("[data-work-stage]")!;
    const leftPane = host.querySelector<HTMLElement>('[data-work-pane="people"]');
    const rightPane = host.querySelector<HTMLElement>('[data-work-pane="progress"]');
    if (!leftPane || !rightPane) return;
    const panes = [leftPane, rightPane] as const;
    const [people, progress] = panes;
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    let hovered: string | null = null;
    let unspace: (() => void) | undefined;
    let connections: Connection[] = [];
    let x0 = 0,
      x1 = 0,
      height = 0;
    let pending = true;
    function hover(id: string | null) {
      if (id === hovered) return;
      hovered = id;
      trace(id);
    }
    function measure() {
      pending = false;
      const scroll = progress.scrollTop;
      unspace?.();
      unspace = undefined;
      const rect = svg.getBoundingClientRect();
      const left = people.querySelector<HTMLElement>("[data-work-list]");
      const right = progress.querySelector<HTMLElement>("[data-work-list]");
      height = 0;
      if (!rect.width || !left || !right) return;
      connections = readConnections(stage, people, progress, rect, variant === "light");
      if (variant === "align" && connections.length) {
        unspace = alignRows(connections, panes, [left, right]);
        people.scrollTop = progress.scrollTop = Math.min(
          scroll,
          progress.scrollHeight - progress.clientHeight,
        );
        connections = readConnections(stage, people, progress, rect, false);
      }
      const leftEdge = left.getBoundingClientRect().right - rect.left;
      const rightEdge = right.getBoundingClientRect().left - rect.left;
      x0 = variant === "light" ? leftEdge : Math.round(leftEdge) + 4;
      x1 = variant === "light" ? rightEdge : Math.round(rightEdge) + (variant === "ascii" ? 4 : 8);
      height = rect.height;
    }
    function paint() {
      frame = 0;
      if (pending) measure();
      if (!height || x1 <= x0 || document.hidden) {
        hover(null);
        setView(null);
        return;
      }
      const routes = visibleRoutes(
        connections,
        people.scrollTop,
        progress.scrollTop,
        x0,
        x1,
        height,
        variant === "light",
      );
      if (hovered && !routes.some((r) => r.id === hovered)) hover(null);
      setView({ x0, x1, height, routes, motion: !motion.matches });
    }
    function schedule() {
      if (!frame) frame = requestAnimationFrame(paint);
    }
    function reflow() {
      pending = true;
      schedule();
    }
    function scroll(event: Event) {
      if (unspace) {
        const pane = event.currentTarget === people ? people : progress;
        const other = pane === people ? progress : people;
        if (Math.abs(other.scrollTop - pane.scrollTop) > 1) other.scrollTop = pane.scrollTop;
      }
      schedule();
    }
    function point(event: PointerEvent) {
      if (variant === "light") return;
      if (event.target === host && event.type === "pointermove") {
        const box = svg.getBoundingClientRect();
        const location = new DOMPoint(event.clientX - box.left, event.clientY - box.top);
        for (const path of [...svg.querySelectorAll<SVGPathElement>("[data-bridge]")].reverse()) {
          if (path.isPointInStroke(location)) {
            hover(path.closest<SVGGElement>("[data-work-route]")!.dataset.workRoute!);
            return;
          }
        }
      }
      hover(null);
    }
    function visibility() {
      if (document.hidden) {
        cancelAnimationFrame(frame);
        paint();
      } else reflow();
    }
    paint();
    const stop = observeResize(
      [host, ...panes, ...host.querySelectorAll("[data-work-list]")],
      reflow,
    );
    const observer = new MutationObserver(reflow);
    for (const el of panes) {
      el.addEventListener("scroll", scroll, { passive: true });
      observer.observe(el, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: [
          "data-tree-ghost",
          "data-tree-drop",
          "open",
          "data-work-target",
          "data-work-owners",
          "data-ribbons",
          "data-topic-port",
          "data-work-source",
          "data-work-session",
        ],
      });
    }
    host.addEventListener("pointermove", point);
    host.addEventListener("pointerleave", point);
    document.addEventListener("visibilitychange", visibility);
    motion.addEventListener("change", schedule);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      stop();
      unspace?.();
      hover(null);
      for (const el of panes) el.removeEventListener("scroll", scroll);
      host.removeEventListener("pointermove", point);
      host.removeEventListener("pointerleave", point);
      document.removeEventListener("visibilitychange", visibility);
      motion.removeEventListener("change", schedule);
    };
  }, [variant]);

  const routes =
    variant !== "light" &&
    view?.routes.toSorted((a, b) => Number(paths.has(a.id)) - Number(paths.has(b.id)));
  return (
    <svg
      ref={ref}
      aria-hidden
      data-work-links=""
      className="absolute inset-0 z-2 size-full pointer-events-none"
    >
      {view && (
        <>
          <defs>
            <clipPath id={gradient + "-pane"}>
              <rect x={0} y={0} width="100%" height="100%" />
            </clipPath>
            <linearGradient id={gradient + "-edge"} x1="0" y1="0" x2="0" y2="1">
              <stop stopColor="var(--ribbon-edge)" stopOpacity="0" />
              <stop offset=".49" stopColor="var(--ribbon-edge)" />
              <stop offset="1" stopColor="var(--ribbon-edge)" stopOpacity="0" />
            </linearGradient>
            <linearGradient id={gradient + "-gap"}>
              <stop offset=".51" stopColor="var(--color-pac-base)" />
              <stop offset=".86" stopColor="var(--color-pac-base)" stopOpacity="0" />
            </linearGradient>
            <linearGradient id={gradient + "-body"} x1="0" y1="0" x2="1" y2="0">
              <stop stopColor="var(--ribbon-ink)" stopOpacity=".12" />
              <stop offset=".45" stopColor="var(--ribbon-ink)" stopOpacity=".18" />
              <stop offset="1" stopColor="var(--ribbon-ink)" stopOpacity=".29" />
            </linearGradient>
            <linearGradient id={gradient + "-near"}>
              <stop stopColor="var(--ribbon-ink)" stopOpacity=".26" />
              <stop offset="1" stopColor="var(--ribbon-ink)" stopOpacity=".38" />
            </linearGradient>
          </defs>
          {variant === "light" ? (
            <Ribbons view={view} paths={paths} gradient={gradient} />
          ) : (
            routes &&
            routes.map((route) => (
              <Route
                key={route.id}
                route={route}
                variant={variant}
                lit={paths.has(route.id)}
                view={view}
              />
            ))
          )}
        </>
      )}
    </svg>
  );
}
