import { appUsage } from "../analytics";
import { useRouter } from "@tanstack/react-router";
import { DESKTOP, SYSTEM, type DesktopSpace, type PacSystemInfo } from "@t3tools/pac-contracts";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { usePacSnapshot } from "../account/pacAccountStore";
import type { PacApi } from "../api";
import { useDocumentVisible } from "../useDocumentVisible";
import { useConnectionReadout } from "../desktop/ConnectionReadout";
import { useLiveDesktops } from "../desktop/liveDesktopSource";
import { captureSpaceWindow } from "../desktop/windowPreview";
import { NotchDesktopPreview } from "./NotchDesktopPreview";
import { showDesktop } from "../desktop/desktopStore";
import { remoteScreenBlocker } from "../connection/remoteScreenAccess";
import { pacPagePath } from "../pages.logic";
import { useOpenRemoteScreen } from "../remote/openRemoteScreen";
import { pacAccountOf } from "../shell/accountBridge";
import { usePacApi, usePacComputer, usePacResource } from "../usePacApi";
import { reloadPacComputerLink, usePacComputerLink } from "../workspace/useComputerLink";
import { startNotchPresenter, type Live, type Source } from "./NotchPresenter";
import { useNotchBots } from "./notchBots";
import { notchTelemetry } from "./notchTelemetry";
import { notchTransfer } from "./notchTransfer";

function dataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function useAvatar(url: string | null) {
  const [image, setImage] = useState<{ url: string; data: string }>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the network-free panel only receives image data for the active account.
  useEffect(() => {
    if (!url?.startsWith("https://")) return;
    const controller = new AbortController();
    void fetch(url, { credentials: "omit", signal: controller.signal })
      .then(async (response) => {
        const blob = await response.blob();
        if (response.ok && blob.type.startsWith("image/") && blob.size <= 2_000_000)
          setImage({ url, data: await dataUrl(blob) });
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [url]);
  return url?.startsWith("data:image/") ? url : image && image.url === url ? image.data : undefined;
}

function useTelemetry(
  api: PacApi | null,
  scope: string,
  visible: boolean,
  latencyMs: number | null,
) {
  const [sample, setSample] = useState<Live["telemetry"]>();
  const [thumbnail, setThumbnail] = useState<string>();
  const [connection, setConnection] = useState(api);
  // A new prepared connection may reuse the environment ID after reconnecting.
  if (connection !== api) {
    setConnection(api);
    setSample(undefined);
    setThumbnail(undefined);
  }
  // Sample the same route readout as the account menu, without triggering extra pings.
  const routeLatency = useEffectEvent(() => latencyMs);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sample ACO slowly for alerts, fetching desktop images only on the device page.
  useEffect(() => {
    if (!api) return;
    const ctrl = new AbortController();
    const signal = ctrl.signal;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let rev = "";
    let cachedFrame: string | undefined;
    const refresh = async () => {
      if (!visible) return;
      try {
        for (const [node, source] of useLiveDesktops.getState().nodes) {
          if (
            source.computerKey !== scope ||
            !node.isConnected ||
            !node.checkVisibility({ visibilityProperty: true, opacityProperty: true })
          )
            continue;
          const frame = await captureSpaceWindow(node);
          if (signal.aborted) return;
          if (frame) return frame;
        }
        const { spaces, activeSpaceId } = await api.get<{
          spaces: DesktopSpace[];
          activeSpaceId: string;
        }>(DESKTOP.spaces, { signal });
        const space = spaces.find((item) => item.spaceId === activeSpaceId);
        const version = space?.previewRev || space?.agent?.previewRev;
        if (!version) {
          cachedFrame = undefined;
          rev = "";
          return;
        }
        const key = activeSpaceId + ":" + version;
        if (key === rev) return cachedFrame;
        const blob = await api.download(DESKTOP.spacePreview(activeSpaceId), {
          query: { rev: version },
          signal,
        });
        if (!blob.type.startsWith("image/") || !blob.size) return;
        cachedFrame = await dataUrl(blob);
        rev = key;
        return cachedFrame;
      } catch {
        cachedFrame = undefined;
        rev = "";
      }
    };
    const tick = async () => {
      await Promise.all([
        refresh().then((preview) => {
          if (visible && !signal.aborted)
            setSample((last) => ({
              cpu: last?.cpu ?? [],
              memory: last?.memory ?? [],
              ...(last?.latencyMs ? { latencyMs: last.latencyMs } : {}),
              ...(preview ? { preview } : {}),
            }));
        }),
        api
          .get<PacSystemInfo>(SYSTEM.info, { signal })
          .then((info) => {
            const ms = routeLatency();
            if (!signal.aborted)
              setSample((last) => ({
                ...last,
                latencyMs:
                  ms !== null && ms >= 0 ? [...(last?.latencyMs ?? []).slice(-29), ms] : [],
                cpu: [...(last?.cpu ?? []).slice(-29), info.cpu.percent],
                memory: [...(last?.memory ?? []).slice(-29), info.memory.percent],
              }));
          })
          .catch(() => {
            if (!signal.aborted) setSample((last) => ({ ...last, cpu: [], memory: [] }));
          }),
      ]);
      if (!signal.aborted) timer = setTimeout(() => void tick(), visible ? 3000 : 30000);
    };
    void tick();
    return () => {
      ctrl.abort();
      clearTimeout(timer);
    };
  }, [api, scope, visible]);
  return {
    telemetry: api ? notchTelemetry(sample, latencyMs, thumbnail) : undefined,
    renderThumbnail: visible && !!api && !sample?.preview,
    setThumbnail,
  };
}

export function NotchSource() {
  const sourceRef = useRef<Source>({});
  const router = useRouter();
  const { computer } = usePacComputer();
  const api = usePacApi();
  const environmentId = computer?.environmentId;
  const scope = environmentId ?? "";
  const online = !!api && computer?.status === "online";
  const [observing, observe] = useState(false);
  const cloud = online && !computer.isLocal ? computer : null;
  const visible = useDocumentVisible();
  // Keep the route subscribed between visits. The main window can be hidden
  // while the independent HUD is open, in which case request a fresh snapshot.
  const { latencyMs } = useConnectionReadout(cloud, observing, observing && !visible);
  const { telemetry, renderThumbnail, setThumbnail } = useTelemetry(
    cloud ? api : null,
    scope,
    observing,
    latencyMs,
  );
  const link = usePacComputerLink(environmentId ?? null, 30000);
  const remote = useOpenRemoteScreen(link.state?.canPrepareScreen ? api : null);
  const account = pacAccountOf(usePacSnapshot());
  const avatar = useAvatar(account?.avatar ?? null);
  const targets = usePacResource<{ bots: { botId: string; homeId?: string; name: string }[] }>(
    "/pac/omb/bots",
    {
      persist: false,
    },
  );
  const bots = online ? (targets.data?.bots ?? []) : [];
  const { runs, liveRuns, completed, avatars } = useNotchBots(online ? api : null);
  const [transfer, setTransfer] = useState<Live["transfer"]>();
  const [receiver] = useState(() => notchTransfer(setTransfer));
  const devices: Live["devices"][number][] = [];
  if (computer && !computer.isLocal)
    devices.push({
      id: scope,
      name: computer.label,
      cloud: true,
      online,
      control: online,
      receive: online,
    });
  const linked = link.devices.filter((device) => !device.isLocal);
  for (const device of linked) {
    const connected = online && !!link.state?.available && !link.error && device.online;
    devices.push({
      id: device.id,
      name: device.name,
      cloud: false,
      online: connected,
      control: connected && remoteScreenBlocker(device, null) === null,
      receive: connected && !device.blocker,
    });
  }
  const refreshTargets = useEffectEvent(() => targets.reload());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refresh device reachability for alerts, plus file destinations while the panel is open.
  useEffect(() => {
    if (!environmentId || !online) return;
    const reload = () => reloadPacComputerLink(environmentId, { refresh: true });
    if (observing) {
      reload();
      refreshTargets();
    }
    const timer = setInterval(
      () => {
        reload();
        if (observing) refreshTargets();
      },
      observing ? 30000 : 60000,
    );
    return () => clearInterval(timer);
  }, [observing, environmentId, online]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- own the native window subscriptions and in-flight uploads.
  useEffect(() => {
    const stop = startNotchPresenter(appAtomRegistry, router, sourceRef.current);
    return () => {
      stop();
      receiver.clear();
    };
  }, [router, receiver]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- update the native window and its action handlers from the same committed snapshot.
  useLayoutEffect(() => {
    const source = sourceRef.current;
    source.completed = completed;
    source.live = {
      scope,
      devices,
      ...(account
        ? {
            user: {
              name: account.name || account.email.split("@")[0] || account.email,
              ...(avatar ? { avatar } : {}),
            },
          }
        : {}),
      ...(telemetry ? { telemetry } : {}),
      ...(transfer ? { transfer } : {}),
      bots: bots.map((bot) => ({
        id: bot.botId,
        name: bot.name,
        avatar: avatars.get(bot.homeId ?? bot.botId) ?? "",
      })),
      runs: liveRuns,
    };
    source.act = (action) => {
      if (action.type === "observe") {
        observe(action.active);
        return;
      }
      if (!("scope" in action) || action.scope !== scope) return;
      if (action.type === "file") {
        const bot = bots.find((b) => b.botId === action.targetId);
        const device = linked.find((d) => d.id === action.targetId);
        const allowed = devices.some(
          (d) => d.receive && d.id === action.targetId && d.cloud === (action.target === "cloud"),
        );
        receiver.chunk(
          action,
          !online || !api
            ? null
            : action.target === "bot"
              ? bot
                ? { api, bot }
                : null
              : !allowed
                ? null
                : action.target === "cloud"
                  ? { api }
                  : device
                    ? { api, device }
                    : null,
        );
        return;
      }
      if (!online || !computer) return;
      if (action.type === "bot") {
        const run = runs.find((r) => r.id === action.id);
        if (!run) return;
        appUsage(computer.environmentId).action("notch_bot_requested");
        void window.desktopBridge?.revealWindow();
        void router.navigate({ to: pacPagePath("bots", run.path) });
        return;
      }
      const target = devices.find((d) => d.id === action.id && d.control);
      if (!target) return;
      appUsage(computer.environmentId).action("notch_computer_requested");
      if (target.cloud) {
        void window.desktopBridge?.revealWindow();
        showDesktop(computer.environmentId);
        void router.navigate({ to: pacPagePath("desktop") });
      } else {
        const device = linked.find((d) => d.id === action.id);
        if (device)
          remote({
            environmentId: computer.environmentId,
            slug: device.slug,
            name: device.name,
            clickedAt: Date.now(),
          });
      }
    };
    source.publish?.();
  });
  return renderThumbnail && api && environmentId ? (
    <NotchDesktopPreview api={api} computerKey={environmentId} publish={setThumbnail} />
  ) : null;
}
