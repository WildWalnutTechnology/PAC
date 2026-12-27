import { avatarForStyle, castOf, homeAvatarSpec, saveAvatarChoice } from "@pac/mascot";
import { BOTS, type Bot } from "@t3tools/pac-contracts";
import { useEffect } from "react";
import type { PacApi } from "../api";
import {
  currentPacApi,
  invalidatePacRead,
  pacApiScope,
  pacCache,
  pacCacheKey,
  pacReadName,
  usePacCachedRead,
  PAC_NAVIGATION_REUSE_MS,
} from "../cache/pacCache";
import { botFrameWindow, postToBotFrame } from "./botFrame";

type Directory = { bots: Bot[] };
type HomeLinks = { bots: { botId: string; homeId?: string }[] };

function useDirectory(api: PacApi | null, scope = pacApiScope(api)) {
  return usePacCachedRead<Directory>({
    api,
    scope,
    path: api || scope ? BOTS.list : null,
    reuseMs: PAC_NAVIGATION_REUSE_MS,
  });
}

// Lists addressed by PAC id keep their order and destinations from /pac/omb/bots.
export function useBotProfiles(api: PacApi | null, scope = pacApiScope(api)) {
  const { data } = useDirectory(api, scope);
  return new Map(data?.bots.map((bot) => [bot.botId, bot]));
}

export function homeLooks(
  bots: readonly Pick<Bot, "botId" | "homeLook" | "avatar">[],
  legacy?: HomeLinks,
) {
  const ids = new Map(legacy?.bots.map((row) => [row.botId, row.homeId]));
  const looks = new Map<string, string>();
  for (const bot of bots) {
    if (bot.homeLook?.id) {
      if (bot.avatar) looks.set(bot.homeLook.id, bot.avatar);
      continue;
    }
    const id = ids.get(bot.botId);
    if (!id || looks.has(id)) continue;
    // Older ACO directories seed the workspace portrait with the PAC id. Resolve
    // both themes here before the embedded app can seed them with its own id.
    const card = avatarForStyle("card", bot.botId, bot.avatar);
    const cast = avatarForStyle("3d", bot.botId, bot.avatar);
    looks.set(id, `${card}|${cast}`);
  }
  return looks;
}

export function useHomeLooks(api: PacApi | null) {
  const { data, updatedAt } = useDirectory(api);
  const bots = updatedAt && updatedAt >= performance.timeOrigin ? data?.bots : undefined;
  const legacy = usePacCachedRead<HomeLinks>({
    api,
    scope: pacApiScope(api),
    path: bots?.some((bot) => !bot.homeLook?.id) ? "/pac/omb/bots" : null,
    reuseMs: PAC_NAVIGATION_REUSE_MS,
    persist: false,
  });
  return homeLooks(bots ?? [], legacy.data);
}

// The embedded editor knows only the home id. Resolve its PAC id on this computer,
// keeping other theme choices and all non-appearance settings intact.
export async function saveHomeLook(api: PacApi, id: string, value: string) {
  const [choice] = value.split("|");
  if (!choice || (!castOf(choice) && avatarForStyle("card", id, choice) !== choice)) return;
  const { bots } = await api.get<Directory>(BOTS.list);
  let bot = bots.find((row) => row.homeLook?.id === id);
  if (!bot && bots.some((row) => !row.homeLook)) {
    const legacy = await api.get<HomeLinks>("/pac/omb/bots");
    const pacId = legacy.bots.find((row) => row.homeId === id)?.botId;
    bot = bots.find((row) => row.botId === pacId);
  }
  if (!bot || currentPacApi(api) !== api) return;
  const saved = bot.avatar || (bot.homeLook && homeAvatarSpec(bot.homeLook));
  const avatar = saveAvatarChoice(saved, choice);
  const botId = bot.botId;
  await api.patch(BOTS.one(botId), { avatar });
  if (currentPacApi(api) !== api) return;
  const scope = pacApiScope(api);
  if (scope) {
    const key = pacCacheKey(scope, pacReadName(BOTS.list));
    const cached = pacCache.read(key)?.data as Directory | undefined;
    invalidatePacRead(api, BOTS.list);
    const current = cached?.bots.some((row) => row.botId === botId) ? cached.bots : bots;
    pacCache.write(key, {
      bots: current.map((row) => (row.botId === botId ? { ...row, avatar } : row)),
    });
  }
  return avatar;
}

export function useBotAvatarSync(api: PacApi | null, origin: string | null, loaded: boolean) {
  const looks = useHomeLooks(origin ? api : null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- PAC profile edits also apply to the already mounted chat document.
  useEffect(() => {
    if (loaded && origin && looks.size)
      postToBotFrame({ type: "avatars", values: Object.fromEntries(looks) });
  }, [loaded, origin, looks]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- receive avatar selections only from the active computer's Bot document.
  useEffect(() => {
    if (!api || !origin) return;
    const receive = (event: MessageEvent) => {
      if (event.source !== botFrameWindow() || event.origin !== origin) return;
      const data = event.data;
      if (data?.source !== "pac-omb" || data.type !== "save-avatar") return;
      const { id, value, requestId } = data;
      if (
        typeof id !== "string" ||
        !id ||
        typeof value !== "string" ||
        value.length > 4096 ||
        typeof requestId !== "string"
      )
        return;
      void saveHomeLook(api, id, value)
        .catch(() => undefined)
        .then((avatar) => {
          if (event.source !== botFrameWindow()) return;
          if (avatar) postToBotFrame({ type: "avatars", values: { [id]: avatar } });
          postToBotFrame({ type: "avatar-saved", requestId, ok: !!avatar });
        });
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [api, origin]);
}
