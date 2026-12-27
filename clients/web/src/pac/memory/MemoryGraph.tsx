import { MEMORY, type MemoryItem, type MemoryItemsPage } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import "./memoryGraph.css";
import { MemoryParticles } from "./MemoryParticles";
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  MinusIcon,
  PlusIcon,
  ScanIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { formatFixed } from "~/lib/formatBytes";
import { observeResize } from "~/lib/observeResize";
import { usePacApi } from "../usePacApi";
import { itemTitle } from "./memoryPalace.logic";
import { useMemoryTypeLabel } from "./useMemoryTypeLabel";

const colors = {
  episode: "#5B7CFF",
  agent_case: "#078778",
  agent_skill: "#7952cd",
};

const positions = [
  [0.69, -0.54],
  [-0.66, 0.61],
  [-0.52, -0.83],
  [0.52, 0.87],
  [-0.99, -0.11],
  [1, 0.18],
  [0.12, -1],
  [-0.12, 1],
] as const;
const compactPositions = [
  [1, -0.46],
  [-1, 0.54],
  [-0.84, -1],
  [0.82, 1],
] as const;

const label = itemTitle;
const origin = { x: 0, y: 0, zoom: 1 };

interface GraphProps {
  phoneAvatar?: React.ReactNode;
  items: readonly MemoryItem[];
  scope: string;
  query: string;
  online: boolean;
  onSelect: (item: MemoryItem) => void;
}

export function MemoryGraph(props: GraphProps) {
  const gt = useGT();
  const [focus, setFocus] = useState<MemoryItem>();
  const seed = props.query
    ? undefined
    : (props.items.find((item) => item.uri === focus?.uri) ?? focus ?? props.items[0]);
  const query = props.query || (seed ? label(seed).slice(0, 512) : "");
  return (
    <div
      data-memory-graph=""
      className="relative isolate flex min-h-[500px] flex-1 flex-col overflow-hidden bg-background text-foreground"
    >
      {!props.query && seed ? (
        <div className="absolute left-4 top-4 z-10 max-w-[calc(100%-10rem)] text-xs sm:left-6 sm:top-5">
          <label className="relative flex max-w-full items-center gap-2 rounded-full border border-border bg-card/90 px-3 py-2 backdrop-blur-md">
            <span className="shrink-0 text-muted-foreground">{gt`Focus memory`}</span>
            <select
              className="min-w-0 max-w-48 cursor-pointer appearance-none truncate bg-transparent pr-5 font-medium"
              value={seed.uri}
              onChange={(event) => {
                const item = props.items.find((row) => row.uri === event.target.value);
                if (item) {
                  setFocus(item);
                  props.onSelect(item);
                }
              }}
            >
              {!props.items.some((item) => item.uri === seed.uri) ? (
                <option value={seed.uri}>{label(seed)}</option>
              ) : null}
              {props.items.map((item) => (
                <option key={item.uri} value={item.uri}>
                  {label(item).slice(0, 100)}
                </option>
              ))}
            </select>
            <ChevronDownIcon className="pointer-events-none absolute right-3 size-3.5 opacity-70" />
          </label>
        </div>
      ) : null}
      <GraphCanvas
        key={JSON.stringify([seed?.uri, query, props.online])}
        {...props}
        seed={seed}
        query={query}
        onSelect={(item) => {
          if (!props.query) setFocus(item);
          props.onSelect(item);
        }}
      />
    </div>
  );
}

function GraphCanvas(props: GraphProps & { seed: MemoryItem | undefined }) {
  const gt = useGT();
  const typeLabel = useMemoryTypeLabel();
  const api = usePacApi();
  const { scope, query, online, seed } = props;
  const [result, setResult] = useState<MemoryItemsPage | null | undefined>(() =>
    !seed && query ? { total: props.items.length, items: [...props.items] } : undefined,
  );
  const [attempt, retry] = useState(0);
  const [page, setPage] = useState(0);
  const [camera, setCamera] = useState(origin);
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const [{ width, height }, setSize] = useState({ width: 900, height: 520 });
  const [measure] = useState(() => (node: HTMLDivElement | null) => {
    if (!node) return;
    return observeResize(node, ([entry]) => {
      if (entry) setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- request the active scope's EverOS matches and discard late responses
  useEffect(() => {
    if (!api || !online || !query || !seed) return;
    const controller = new AbortController();
    const timer = setTimeout(
      () => {
        void api
          .post<MemoryItemsPage>(
            MEMORY.search,
            { scope, query, kind: "episode", method: "hybrid" },
            { signal: controller.signal },
          )
          .then(
            (page) => {
              if (!controller.signal.aborted) setResult(page);
            },
            () => {
              if (!controller.signal.aborted) setResult(null);
            },
          );
      },
      attempt ? 0 : 150,
    );
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [api, online, scope, query, seed, attempt]);

  const sameThread = (item: MemoryItem) => Boolean(seed?.session && item.session === seed.session);
  const hits = result?.items ?? [];
  const siblings = props.items.filter(sameThread);
  const related = new Map(hits.map((item) => [item.uri, item]));
  for (const sibling of siblings) {
    if (!related.has(sibling.uri)) related.set(sibling.uri, sibling);
  }
  if (seed) related.delete(seed.uri);
  const compact = width < 750;
  const slots = compact ? compactPositions : positions;
  const pageCount = Math.ceil(related.size / slots.length);
  const currentPage = Math.max(0, Math.min(page, pageCount - 1));
  const nodes = [...related.values()].slice(
    currentPage * slots.length,
    (currentPage + 1) * slots.length,
  );
  const showPage = (index: number) => {
    setCamera(origin);
    setPage(index);
  };
  const scale = camera.zoom;
  const zoom = (change: number) =>
    setCamera((prev) => ({ ...prev, zoom: Math.max(0.55, Math.min(2.5, prev.zoom + change)) }));
  const points = nodes.map((item, i) => {
    const [dx, dy] = nodes.length === 1 ? [0.83, -0.85] : slots[i]!;
    const radiusX = Math.min(535, width / 2 - (compact ? 67 : 95));
    const radiusY = Math.min(300, height / 2 - 89);
    return {
      item,
      x: Math.round(dx * radiusX),
      y: Math.round(dy * radiusY),
      color: colors[item.kind],
    };
  });
  const single = points.length === 1 ? points[0] : undefined;
  const [hover, setHover] = useState<string>();
  const node = (item: MemoryItem | undefined, center: boolean) => {
    const type = item && item.kind;
    const color = type ? colors[type] : colors.episode;
    const size = center ? 14 : 6 + Math.round(Math.min(1, Math.max(0, item?.score ?? 0.4)) * 4);
    const caption = item ? label(item) : query;
    if (props.phoneAvatar)
      return (
        <button
          type="button"
          data-aios-node={center ? "center" : "related"}
          aria-label={caption}
          disabled={!item}
          onClick={() => item && props.onSelect(item)}
          onFocus={() => setHover(item?.uri)}
          onBlur={() => setHover(undefined)}
        >
          {center ? (
            props.phoneAvatar
          ) : (
            <span className="line-clamp-2 wrap-anywhere">{caption}</span>
          )}
        </button>
      );
    return (
      <button
        type="button"
        disabled={!item}
        onClick={() => item && props.onSelect(item)}
        onPointerEnter={() => setHover(item?.uri)}
        onPointerLeave={() => setHover(undefined)}
        onFocus={() => setHover(item?.uri)}
        onBlur={() => setHover(undefined)}
        className="relative flex items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring enabled:cursor-pointer"
        style={{ color, width: 44, height: 44 }}
      >
        <span data-memory-core="" style={{ width: size, height: size }} />
        <span
          className={`absolute left-1/2 flex -translate-x-1/2 flex-col items-center gap-1 text-center text-black ${width < 370 ? "w-24" : compact ? "w-28" : center ? "w-52" : "w-44"}`}
          style={{
            top: 22 + (center ? (compact ? 36 : 49) : compact ? 22 : 29),
          }}
        >
          <span
            data-memory-label=""
            className={`line-clamp-2 max-w-full wrap-anywhere ${center ? "text-base font-semibold" : "text-pac-sm font-medium leading-4.5"}`}
          >
            {caption}
          </span>
          {type ? (
            <span
              data-memory-label=""
              className="flex items-center gap-1.5 text-2xs leading-4 text-muted-foreground"
            >
              <span style={{ color }}>{typeLabel(type)}</span>
              {!center && item && item.score !== null ? (
                <span className="font-mono tabular-nums">
                  · <span>{formatFixed(item.score, 3)}</span>
                </span>
              ) : null}
            </span>
          ) : null}
        </span>
      </button>
    );
  };
  return (
    <>
      <div
        ref={measure}
        className="relative min-h-[460px] flex-1 touch-none cursor-grab overflow-hidden select-none active:cursor-grabbing"
        onPointerDown={(event) => {
          if (
            event.button !== 0 ||
            (event.target instanceof Element && event.target.closest("button"))
          )
            return;
          pointer.current = null;
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { x: event.clientX - camera.x, y: event.clientY - camera.y };
        }}
        onPointerLeave={() => {
          pointer.current = null;
        }}
        onPointerMove={(event) => {
          if (!drag.current && event.pointerType !== "touch") {
            const bounds = event.currentTarget.getBoundingClientRect();
            pointer.current = {
              x:
                (event.clientX - bounds.left - width / 2 - camera.x) / scale + (single?.x ?? 0) / 2,
              y:
                (event.clientY - bounds.top - height / 2 - camera.y) / scale + (single?.y ?? 0) / 2,
            };
          }
          if (drag.current)
            setCamera({
              x: event.clientX - drag.current.x,
              y: event.clientY - drag.current.y,
              zoom: camera.zoom,
            });
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
      >
        <div
          className="absolute top-1/2 left-1/2"
          style={{
            transform: `translate(${camera.x}px,${camera.y}px) scale(${scale}) translate(${-(single?.x ?? 0) / 2}px,${-(single?.y ?? 0) / 2}px)`,
          }}
        >
          <MemoryParticles
            compact={compact}
            pointer={pointer}
            clouds={[
              {
                x: 0,
                y: 0,
                color: seed ? colors[seed.kind] : colors.episode,
                active: !!hover && hover === seed?.uri,
                muted: false,
                semantic: false,
              },
              ...points.map(({ item, x, y, color }) => ({
                x,
                y,
                color,
                active: hover === item.uri,
                muted: !!hover && hover !== item.uri && hover !== seed?.uri,
                semantic: item.score !== null,
              })),
            ]}
          />
          <svg
            aria-hidden="true"
            width="1"
            height="1"
            className="pointer-events-none absolute overflow-visible"
          >
            {points.map(({ item, x, y, color }) => {
              const active = hover === item.uri;
              const bend = 0.16;
              const curve = `M0 0 Q${x * 0.47 - y * bend} ${y * 0.47 + x * bend} ${x} ${y}`;
              return (
                <g
                  key={item.uri}
                  fill="none"
                  stroke={color}
                  opacity={hover && !active && hover !== seed?.uri ? 0.28 : 1}
                >
                  {item.score !== null ? (
                    <path
                      data-memory-link={active ? "active" : "idle"}
                      d={curve}
                      opacity={active ? 0.85 : 0.36}
                      strokeWidth={active ? 1.4 : 0.75}
                    />
                  ) : null}
                  {sameThread(item) ? (
                    <path
                      d={`M0 0 Q${x / 2 + y * 0.12} ${y / 2 - x * 0.12} ${x} ${y}`}
                      stroke="var(--memory-thread)"
                      opacity=".7"
                      strokeDasharray="4 5"
                    />
                  ) : null}
                </g>
              );
            })}
          </svg>
          <div className="absolute -translate-1/2">{node(seed, true)}</div>
          {points.map(({ item, x, y }) => (
            <div
              key={item.uri}
              className="absolute -translate-1/2 hover:z-10 focus-within:z-10"
              style={{ left: x, top: y }}
            >
              {node(item, false)}
            </div>
          ))}
        </div>
        <div className="absolute right-4 top-4 flex rounded-full border border-border bg-card/90 p-0.5 backdrop-blur-md sm:right-6 sm:top-5">
          {(
            [
              [gt`Zoom out`, MinusIcon, () => zoom(-0.2)],
              [gt`Reset view`, ScanIcon, () => setCamera(origin)],
              [gt`Zoom in`, PlusIcon, () => zoom(0.2)],
            ] as const
          ).map(([name, Icon, action]) => (
            <button
              type="button"
              key={name}
              aria-label={name}
              className="rounded-full p-2 hover:bg-foreground/5"
              onClick={action}
            >
              <Icon className="size-4" />
            </button>
          ))}
        </div>
      </div>
      <div
        className="flex flex-wrap items-center gap-x-5 gap-y-2 px-5 py-3 text-xs text-muted-foreground"
        aria-live="polite"
      >
        <span className="flex items-center gap-1.5">
          <span className="w-5 border-t border-pac-running-blue" />
          {gt`EverOS relevance`}
        </span>
        <span className="flex items-center gap-1.5">
          <span className="w-5 border-t border-dashed" />
          {gt`Same conversation`}
        </span>
        {pageCount > 1 ? (
          <div className="ml-auto flex items-center gap-2 tabular-nums">
            <button
              type="button"
              className="rounded p-1 hover:bg-foreground/5 disabled:opacity-40"
              aria-label={gt`Previous page`}
              disabled={!currentPage}
              onClick={() => showPage(currentPage - 1)}
            >
              <ChevronLeftIcon className="size-4" />
            </button>
            {currentPage + 1} / {pageCount}
            <button
              type="button"
              className="rounded p-1 hover:bg-foreground/5 disabled:opacity-40"
              aria-label={gt`Next page`}
              disabled={currentPage + 1 >= pageCount}
              onClick={() => showPage(currentPage + 1)}
            >
              <ChevronRightIcon className="size-4" />
            </button>
          </div>
        ) : null}
        {!online || !api ? (
          <span>{gt`Local links only`}</span>
        ) : result === null ? (
          <button
            type="button"
            className="underline"
            onClick={() => {
              setResult(undefined);
              retry((v) => v + 1);
            }}
          >{gt`EverOS search failed. Retry`}</button>
        ) : result === undefined ? (
          gt`Searching EverOS…`
        ) : !nodes.length ? (
          gt`No related memories found`
        ) : null}
      </div>
    </>
  );
}
