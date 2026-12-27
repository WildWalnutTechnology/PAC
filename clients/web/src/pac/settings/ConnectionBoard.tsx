import { appUsage } from "../analytics";
import { useGT, useMessages } from "gt-react";
import { Link } from "@tanstack/react-router";
import {
  ChevronLeft,
  ChevronRight,
  Ellipsis,
  History,
  Monitor,
  Settings2,
  Network,
  Server,
  Plus,
  Smartphone,
  Tablet,
} from "lucide-react";
import {
  useId,
  useLayoutEffect,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { ensureLocalApi } from "~/localApi";
import { observeResize } from "~/lib/observeResize";
import {
  Dialog,
  DialogHeader,
  DialogTitle,
  DialogPopup,
  DialogPanel,
} from "~/components/ui/dialog";
import { PAC_WEBSITE_URL } from "../website";
import { pacBridge } from "../account/pacAccountStore";
import { DesktopMonitorPreview } from "../desktop/DesktopMonitorPreview";
import { DESKTOP_TAB } from "../desktop/desktop.logic";
import { activateDesktopTab } from "../desktop/desktopStore";
import { pacPagePath } from "../pages.logic";
import { usePacComputer } from "../usePacApi";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { recentDeviceRead } from "./recentDeviceRead";
import { pacSettingsSection } from "./nav.logic";
import { useCloudComputerChoices } from "./useBridgeComputer";
import { ThisDeviceCard } from "./DeviceNetworkBlocks";
import { PillButton, StatusText } from "./ui";
import "../desktop/appCenterCards.css";
import "./connectionBoard.css";

export type BoardDevice = {
  key: string;
  name: string;
  nameSuffix?: string;
  kind: string;
  connected: boolean | null;
  connectionLabel?: string | undefined;
  cloudOnly?: boolean;
  mobileArt?: string;
  authorized?: boolean;
  status?: "installed";
  /** What a click on the card does (remote control); without it the card opens its settings. */
  open?: (event: { readonly timeStamp: number }) => void;
  /** The card's own accessible name for `open`. */
  openLabel?: string;
  remoteActions?: ReactNode;
} & (
  | { local: true; details: ComponentProps<typeof ThisDeviceCard> }
  | { local?: false; details: ReactNode }
);

function DeviceArtwork({ wallpaper, fallback }: { wallpaper: string | null; fallback: ReactNode }) {
  return (
    <span data-cb-art="">
      {wallpaper ? (
        <span data-pac-picker-machine="">
          <img
            data-cb-wallpaper=""
            alt=""
            src={wallpaper}
            onLoad={({ currentTarget: image }) => {
              image.parentElement?.style.setProperty(
                "--wallpaper-ratio",
                String(image.naturalWidth / image.naturalHeight),
              );
            }}
          />
        </span>
      ) : (
        fallback
      )}
    </span>
  );
}

const wallpapers = recentDeviceRead((read: () => Promise<string | null>) => read(), 60_000);

const outletWidth = 24;
const inletWidthFraction = 0.88;

// Switching computers remounts the board. Ignore the rest of the same scroll gesture in this window.
let lastDeckWheelAt = -Infinity;
function deckWheelStep({ timeStamp, deltaX, deltaY }: WheelEvent) {
  const startsGesture = timeStamp - lastDeckWheelAt > 180;
  lastDeckWheelAt = timeStamp;
  const delta = Math.abs(deltaX) > Math.abs(deltaY) ? deltaX : deltaY;
  return startsGesture && Math.abs(delta) > 8 ? Math.sign(delta) : 0;
}

function deviceKind(kind: string) {
  if (/ipad|tablet/i.test(kind)) return "tablet";
  return /iphone|phone|android/i.test(kind) ? "phone" : "computer";
}

// Device discovery may finish after the account cards are already clickable.
// A centred row settles into its new position. Resizing and scrolling stay direct.
function deviceRowMotion(strip: HTMLElement, drawRoutes: () => void) {
  const positions = () =>
    new Map(
      Array.from(
        strip.querySelectorAll<HTMLElement>("[data-cb-device-key]"),
        (card) => [card, card.offsetLeft] as const,
      ),
    );
  let previous = positions();
  let width = strip.clientWidth;
  let frame = 0;
  const animations: Animation[] = [];
  const stop = () => {
    cancelAnimationFrame(frame);
    for (const animation of animations) animation.cancel();
    animations.length = 0;
  };
  const resize = () => {
    if (width === strip.clientWidth) return;
    stop();
    width = strip.clientWidth;
    previous = positions();
  };
  const recenter = () => {
    const before = previous;
    stop();
    previous = positions();
    if (
      !before.size ||
      width !== strip.clientWidth ||
      strip.scrollWidth > width ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    )
      return;
    const easing = "cubic-bezier(0.22, 1, 0.36, 1)";
    for (const [card, left] of previous) {
      const from = before.get(card);
      if (from === undefined) {
        animations.push(
          card.animate(
            { opacity: [0, 1] },
            { duration: 150, delay: 50, easing, fill: "backwards" },
          ),
        );
      } else if (from !== left) {
        animations.push(
          card.animate(
            { transform: [`translateX(${from - left}px)`, "none"] },
            { duration: 200, easing },
          ),
        );
      }
    }
    // Keep each cable attached without a React render on every frame.
    const follow = () => {
      drawRoutes();
      if (animations.some((animation) => animation.playState === "running")) {
        frame = requestAnimationFrame(follow);
      } else {
        animations.length = 0;
      }
    };
    if (animations.length) frame = requestAnimationFrame(follow);
  };
  return { recenter, resize, stop };
}

export function ConnectionBoard(props: {
  devices: BoardDevice[];
  history?: ReactNode[];
  historyNotice?: ReactNode;
  addDevice: () => void;
  actions: ReactNode;
  children: ReactNode;
}) {
  const gt = useGT();
  const messages = useMessages();
  const addCloudLabel = gt`Add cloud computer`;
  const { computer, computers } = usePacComputer();
  // A browser can be connected directly to its ACO with no desktop account bridge.
  const clouds =
    useCloudComputerChoices(computers) ??
    (computer && !computer.isLocal
      ? [
          {
            ...computer,
            id: computer.environmentId,
            enabled: computer.status === "online",
            canEnter: computer.status === "online",
            choose: null,
          },
        ]
      : []);
  const [picked, setPicked] = useState<string | null>(null);
  const host =
    clouds.find((c) => c.id === picked) ??
    clouds.find((c) => c.environmentId === computer?.environmentId) ??
    clouds[0];
  const index = clouds.findIndex((c) => c.id === host?.id);
  const active = computer !== null && host?.environmentId === computer.environmentId;
  // While previewing an unavailable host, device actions still belong to the previous one.
  const showActions = active || !host;
  const devices = props.devices.filter(
    (device) => showActions || (!device.cloudOnly && device.status !== "installed"),
  );
  if (devices.some((device) => device.mobileArt)) {
    devices.sort(
      (a, b) =>
        Number(!!b.local) - Number(!!a.local) || Number(!!b.connected) - Number(!!a.connected),
    );
  }
  const [historyOpen, setHistoryOpen] = useState(false);
  const status = host?.status ?? "offline";
  const [detailKey, setDetailKey] = useState<string | null>(null);
  const detail = devices.find((d) => d.key === detailKey);
  const readWallpaper = devices.some((d) => d.local) ? pacBridge()?.getLocalWallpaper : null;
  const [wallpaper, setWallpaper] = useState(() =>
    readWallpaper ? (wallpapers.peek(readWallpaper) ?? null) : null,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches the current wallpaper through the desktop bridge while a local device is shown.
  useEffect(() => {
    let alive = true;
    if (readWallpaper) {
      void wallpapers.read(readWallpaper).then(
        (image) => {
          if (alive) setWallpaper(image);
        },
        () => {},
      );
    }
    return () => {
      alive = false;
    };
  }, [readWallpaper]);
  const select = (next: number, explicit = false) => {
    const cloud = clouds[(next + clouds.length) % clouds.length];
    if (!cloud) return;
    setPicked(cloud.id);
    setDetailKey(null);
    setHistoryOpen(false);
    // Scrolling past a disconnected card must not start a connection or request consent.
    if (explicit || cloud.canEnter) cloud.choose?.();
  };
  const addCloud = () => {
    appUsage(computer?.environmentId ?? null).action("computer_add_requested");
    void ensureLocalApi().shell.openExternal(PAC_WEBSITE_URL + "/computers/new");
  };
  const deck = useRef<HTMLDivElement>(null);
  const shelf = useRef<HTMLDivElement>(null);
  const board = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const touch = useRef<number | null>(null);
  const gradient = useId();
  const mask = useId();
  const [scroll, setScroll] = useState({ left: false, right: false });
  const online = active && status === "online";
  const hasRoutes = online && devices.some((d) => d.connected);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- updates measured SVG paths and keeps them in sync with the mounted board and its scrollers.
  useLayoutEffect(() => {
    const stage = board.current,
      strip = shelf.current,
      source = host?.id ? deck.current?.querySelector<HTMLElement>('[data-slot="center"]') : null;
    if (!stage || !strip) return;
    source?.style.setProperty("--cb-port-width", `${outletWidth}px`);
    let previouslyUnverified = new Set<string>();
    const drawRoutes = () => {
      const rect = stage.getBoundingClientRect(),
        viewport = strip.getBoundingClientRect();
      const start = source?.getBoundingClientRect();
      const x = start ? start.left + start.width / 2 - rect.left : 0;
      const y = start ? start.bottom - rect.top : 0;
      const routes = new Map(
        Array.from(
          svg.current?.querySelectorAll<SVGPathElement>("[data-cb-route]") ?? [],
          (path) => [path.getAttribute("data-cb-route"), path],
        ),
      );
      const unverified = new Set<string>();
      let endY = y + 1;
      for (const card of strip.querySelectorAll<HTMLElement>("[data-cb-device-key]")) {
        const key = card.dataset.cbDeviceKey!;
        if (card.dataset.cbState === "unverified") unverified.add(key);
        const route = routes.get(key);
        if (!route) continue;
        const r = card.getBoundingClientRect(),
          mid = r.left + r.width / 2;
        const inletWidth = r.width * inletWidthFraction;
        card.style.setProperty("--cb-port-width", `${inletWidth}px`);
        if (!start || mid < viewport.left || mid > viewport.right) {
          route.removeAttribute("d");
          continue;
        }
        const dest = mid - rect.left,
          half = inletWidth / 2;
        endY = r.top - rect.top;
        const bend = y + (endY - y) * 0.56;
        route.setAttribute(
          "d",
          `M ${x - outletWidth / 2} ${y} C ${x - half * 0.22} ${bend},${dest - half} ${bend},${dest - half} ${endY} H ${dest + half} C ${dest + half} ${bend},${x + half * 0.22} ${bend},${x + outletWidth / 2} ${y} Z`,
        );
        if (previouslyUnverified.has(key)) route.setAttribute("data-cb-reveal", "");
      }
      previouslyUnverified = unverified;
      const fade = svg.current?.querySelector("linearGradient");
      fade?.setAttribute("y1", String(y));
      fade?.setAttribute("y2", String(endY));
    };
    const draw = () => {
      drawRoutes();
      const left = strip.scrollLeft > 1,
        right = strip.scrollWidth - strip.clientWidth - strip.scrollLeft > 1;
      setScroll((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
    };
    const motion = deviceRowMotion(strip, drawRoutes);
    const stopObserving = observeResize([stage, strip], () => {
      motion.resize();
      draw();
    });
    let stopObservingCards = observeResize([...strip.children], draw);
    const cards = new MutationObserver((records) => {
      if (records.some((record) => record.target === strip && record.type === "childList")) {
        motion.recenter();
        stopObservingCards();
        stopObservingCards = observeResize([...strip.children], draw);
      }
      draw();
    });
    cards.observe(strip, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-cb-state"],
    });
    draw();
    strip.addEventListener("scroll", draw, { passive: true });
    const carousel = deck.current;
    carousel?.addEventListener("transitionend", draw);
    return () => {
      motion.stop();
      stopObserving();
      stopObservingCards();
      cards.disconnect();
      strip.removeEventListener("scroll", draw);
      carousel?.removeEventListener("transitionend", draw);
    };
  }, [host?.id]);
  const addSlot = showActions && devices.length === 1 && (
    <button
      data-cb-device=""
      data-cb-rim=""
      data-cb-add-card=""
      data-kind={deviceKind(devices[0]!.kind)}
      aria-label={gt`Add device`}
      onClick={props.addDevice}
    >
      <Plus />
    </button>
  );
  return (
    <div data-pac-connection-board="" ref={board}>
      <svg data-cb-wires="" ref={svg} aria-hidden="true">
        <defs>
          <linearGradient id={gradient} gradientUnits="userSpaceOnUse" x1="0" x2="0">
            <stop stopColor="var(--color-white)" stopOpacity=".14" />
            <stop offset=".35" stopColor="var(--color-white)" stopOpacity=".36" />
            <stop offset="1" stopColor="var(--color-white)" stopOpacity=".92" />
          </linearGradient>
          <mask id={mask}>
            <rect width="100%" height="100%" fill={`url(#${gradient})`} />
          </mask>
        </defs>
        <g key={host?.id} mask={`url(#${mask})`} fill="currentColor" opacity=".14">
          {hasRoutes &&
            devices.map((d) => d.connected && <path key={d.key} data-cb-route={d.key} />)}
        </g>
      </svg>
      <div data-cb-head="">
        <h2>{gt`Cloud computers`}</h2>
        <div>
          {active && (
            <Menu>
              <MenuTrigger
                render={
                  <PillButton tone="ghost" className="size-9 p-0" aria-label={gt`More actions`} />
                }
              >
                <Ellipsis />
              </MenuTrigger>
              <MenuPopup align="end">
                {!!props.history?.length && (
                  <MenuItem onClick={() => setHistoryOpen(true)}>
                    <History />
                    {gt`Device history`}
                  </MenuItem>
                )}
                <MenuItem render={<Link to={pacPagePath("computers", "network")} />}>
                  <Network />
                  {messages(pacSettingsSection("network").label)}
                </MenuItem>
                <MenuItem render={<Link to={pacPagePath("computers", "my-pac")} />}>
                  <Server />
                  {messages(pacSettingsSection("my-pac").label)}
                </MenuItem>
              </MenuPopup>
            </Menu>
          )}
          <PillButton onClick={addCloud}>
            <Plus />
            {addCloudLabel}
          </PillButton>
        </div>
      </div>
      {host && (
        <div data-cb-title="">
          <strong>{host.label}</strong>
          <StatusText tone={status === "online" ? "ok" : "off"}>
            {status === "connecting"
              ? gt({ context: "PAC computer connection" })`Connecting`
              : status === "online"
                ? gt`Online`
                : gt`Offline`}
          </StatusText>
        </div>
      )}
      <div
        data-cb-deck=""
        ref={deck}
        onWheel={(e) => {
          if (clouds.length < 2 || e.ctrlKey) return;
          const step = deckWheelStep(e.nativeEvent);
          if (step) select(index + step);
        }}
        onTouchStart={(e) => {
          touch.current = e.touches[0]?.clientX ?? null;
        }}
        onTouchEnd={(e) => {
          const end = e.changedTouches[0]?.clientX;
          if (
            clouds.length > 1 &&
            touch.current !== null &&
            end !== undefined &&
            Math.abs(end - touch.current) > 40
          )
            select(index + Math.sign(touch.current - end));
          touch.current = null;
        }}
      >
        {clouds.length === 0 ? (
          <button
            data-cb-host=""
            data-cb-rim=""
            data-cb-add-card=""
            data-slot="center"
            aria-label={addCloudLabel}
            onClick={addCloud}
          >
            <Plus />
          </button>
        ) : (
          <>
            {[-1, 1].map((dir) =>
              clouds.length === 1 ? (
                <button
                  key={dir}
                  data-cb-host=""
                  data-cb-rim=""
                  data-cb-add-card=""
                  data-slot={dir < 0 ? "left" : "right"}
                  aria-label={addCloudLabel}
                  onClick={addCloud}
                >
                  <Plus />
                </button>
              ) : (
                <button
                  key={dir}
                  data-cb-nav=""
                  data-side={dir}
                  aria-label={dir < 0 ? gt`Previous cloud computer` : gt`Next cloud computer`}
                  onClick={() => select(index + dir, true)}
                >
                  {dir < 0 ? <ChevronLeft /> : <ChevronRight />}
                </button>
              ),
            )}
            {clouds.map((cloud, i) => {
              const offset = (i - index + clouds.length) % clouds.length;
              const slot =
                offset === 0
                  ? "center"
                  : offset === 1
                    ? "right"
                    : offset === clouds.length - 1
                      ? "left"
                      : null;
              if (!slot) return null;
              const id = cloud.environmentId;
              return (
                <div
                  data-cb-host=""
                  data-cb-rim=""
                  data-slot={slot}
                  data-port={(slot === "center" && hasRoutes) || undefined}
                  key={cloud.id}
                >
                  <DesktopMonitorPreview computerKey={id ?? null} status={cloud.status} />
                  {slot === "center" && id && cloud.canEnter ? (
                    <Link
                      data-cb-hit=""
                      aria-label={cloud.label}
                      to={pacPagePath("desktop", "snapshot")}
                      onClick={() => {
                        cloud.choose?.();
                        activateDesktopTab(id, DESKTOP_TAB);
                      }}
                    />
                  ) : (
                    <button
                      data-cb-hit=""
                      aria-label={cloud.label}
                      disabled={slot === "center" && !cloud.enabled}
                      onClick={() => select(i, true)}
                    />
                  )}
                </div>
              );
            })}
          </>
        )}
      </div>
      <div data-cb-head="" data-cb-devices-head="">
        <div>
          <h2>
            {gt`My devices`}
            {devices.some((d) => d.mobileArt) && (
              <span className="ms-2 text-sm font-normal text-muted-foreground">
                {devices.length}
              </span>
            )}
          </h2>
          {active && !!props.history?.length && (
            <PillButton
              tone="ghost"
              className="px-2 text-muted-foreground"
              onClick={() => setHistoryOpen(true)}
            >
              <History />
              {gt`Device history` + " (" + props.history.length + ")"}
            </PillButton>
          )}
        </div>
        <div>
          {(scroll.left || scroll.right) &&
            [-1, 1].map((dir) => (
              <button
                key={dir}
                data-cb-arrow=""
                disabled={dir < 0 ? !scroll.left : !scroll.right}
                aria-label={dir < 0 ? gt`Scroll devices left` : gt`Scroll devices right`}
                onClick={() =>
                  shelf.current?.scrollBy({
                    left: dir * shelf.current.clientWidth * 0.8,
                    behavior: "auto",
                  })
                }
              >
                {dir < 0 ? <ChevronLeft /> : <ChevronRight />}
              </button>
            ))}
          {showActions && props.actions}
        </div>
      </div>
      <div data-cb-shelf="" ref={shelf} data-single={devices.length === 1 || undefined}>
        {addSlot}
        {devices.map((d) => {
          const kind = deviceKind(d.kind);
          const Icon = kind === "tablet" ? Tablet : kind === "phone" ? Smartphone : Monitor;
          const connected = online && d.connected === true;
          const unverified = online && d.connected === null;
          return (
            <div
              key={d.key}
              data-cb-device=""
              data-cb-rim=""
              data-kind={kind}
              data-cb-mobile={d.mobileArt ? "" : undefined}
              data-cb-duplicate={d.nameSuffix ? "" : undefined}
              data-cb-authorized={(online && !connected && d.authorized) || undefined}
              data-cb-device-key={d.key}
              data-cb-state={connected ? "connected" : unverified ? "unverified" : "disconnected"}
              data-port={connected || undefined}
            >
              <button
                type="button"
                data-cb-hit=""
                aria-label={showActions && d.open ? (d.openLabel ?? d.name) : d.name}
                onClick={(event) => (showActions && d.open ? d.open(event) : setDetailKey(d.key))}
              />
              {showActions && d.remoteActions && (
                <div className="absolute start-3 top-3 z-2 rounded-full bg-pac-card/85">
                  {d.remoteActions}
                </div>
              )}
              <button
                type="button"
                data-cb-gear=""
                aria-label={gt`Settings for ${{ device: d.name }}`}
                onClick={() => setDetailKey(d.key)}
              >
                <Settings2 />
              </button>
              <DeviceArtwork
                wallpaper={d.local ? wallpaper : null}
                fallback={
                  d.mobileArt ? (
                    <img alt="" src={d.mobileArt} data-cb-mobile-art="" />
                  ) : (
                    <Icon size={40} strokeWidth={1.5} />
                  )
                }
              />
              <strong>
                {d.nameSuffix ? (
                  <span className="flex">
                    <span className="truncate">{d.name.slice(0, -d.nameSuffix.length)}</span>
                    <span className="shrink-0 whitespace-pre">{d.nameSuffix}</span>
                  </span>
                ) : (
                  d.name
                )}
              </strong>
              <StatusText tone={connected ? "ok" : "off"}>
                {d.status === "installed"
                  ? gt`Installed`
                  : connected
                    ? gt`Connected`
                    : online && d.connectionLabel
                      ? d.connectionLabel
                      : unverified
                        ? gt`Connection unverified`
                        : gt`Not connected`}
              </StatusText>
            </div>
          );
        })}
        {addSlot}
      </div>
      {showActions && props.children}
      <Dialog open={active && historyOpen} onOpenChange={setHistoryOpen}>
        <DialogPopup className="max-w-xl">
          <DialogHeader>
            <DialogTitle>{gt`Device history`}</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            {props.historyNotice ?? (props.history?.length ? props.history : gt`No past devices.`)}
          </DialogPanel>
        </DialogPopup>
      </Dialog>
      <Dialog
        open={!!detail}
        onOpenChange={(v) => {
          if (!v) setDetailKey(null);
        }}
      >
        {active && detail?.local ? (
          <DialogPopup
            data-pac-task-dialog=""
            variant="solid"
            className="overflow-hidden sm:max-w-[720px] [&>button]:end-4 [&>button]:top-4 [&>button]:z-10"
          >
            <ThisDeviceCard
              {...detail.details}
              dialogArtwork={
                <DeviceArtwork
                  wallpaper={wallpaper}
                  fallback={<Monitor size={40} strokeWidth={1.5} />}
                />
              }
            />
          </DialogPopup>
        ) : (
          <DialogPopup data-pac-task-dialog="" className="max-w-xl">
            <DialogHeader>
              <DialogTitle>{detail?.name}</DialogTitle>
            </DialogHeader>
            <DialogPanel>
              {!detail?.local && (active || detail?.status === "installed")
                ? detail?.details
                : gt`Connect this cloud computer to manage hardware capabilities and role notes for remote devices.`}
            </DialogPanel>
          </DialogPopup>
        )}
      </Dialog>
    </div>
  );
}
