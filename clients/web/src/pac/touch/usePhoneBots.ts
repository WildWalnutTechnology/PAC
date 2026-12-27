import { useEffect } from "react";
import type { PacApi } from "../api";
import { useProjectBotList } from "../bots/ProjectBotRows";
import { usePacApi, usePacComputer, usePacResource } from "../usePacApi";
import type { PhoneBot } from "./botActivity";
import { usePhoneBotActivity } from "./usePhoneTaskFeed";

type Directory = { bots: { botId: string; name: string; homeId?: string }[] };

// The live stream is scoped to the visible view. Preserve only the placement
// and artwork on this connection, never titles, task data or a previous link.
export function phoneRosterLayout(bots: readonly PhoneBot[]) {
  return new Map(
    bots.map(({ botId, avatar, pinned }, order) => [botId, { order, avatar, pinned }]),
  );
}
type Layout = ReturnType<typeof phoneRosterLayout>;
const layouts = new WeakMap<PacApi, Layout>();

export function phoneDirectoryRows(
  directory: Directory["bots"],
  layout: Layout | undefined,
): PhoneBot[] {
  const position = (id?: string) => (id ? (layout?.get(id)?.order ?? Infinity) : Infinity);
  return directory
    .toSorted((a, b) => position(a.homeId) - position(b.homeId))
    .map(({ botId, homeId, name }) => {
      const last = homeId ? layout?.get(homeId) : undefined;
      return {
        botId: homeId || botId,
        name,
        path: homeId ? "active/" + encodeURIComponent(homeId) : botId,
        pinned: last?.pinned ?? false,
        ...(last?.avatar && { avatar: last.avatar }),
        role: "",
        project: "",
        threads: [],
      };
    });
}

export function usePhoneBots() {
  const api = usePacApi();
  const { computer } = usePacComputer();
  const live = usePhoneBotActivity(api);
  const directory = usePacResource<Directory>(null, { reuseMs: 15_000, persist: false });
  const projects = useProjectBotList(computer?.environmentId ?? null);
  const profiles = new Map(projects.data?.bots.map((bot) => [bot.botId, bot]));
  const roster = directory.data?.bots;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- retain just the committed layout when leaving the roster for a conversation
  useEffect(() => {
    if (api && live) layouts.set(api, phoneRosterLayout(live));
  }, [api, live]);
  const bots = live ?? (roster && phoneDirectoryRows(roster, api ? layouts.get(api) : undefined));
  // Never associate a profile by display name. Older directories have no home id.
  const mapping = new Map(roster?.map((bot) => [bot.homeId || bot.botId, bot.botId]));
  return {
    computer,
    directory,
    bots: bots?.map((bot) => {
      const profile = profiles.get(mapping.get(bot.botId) ?? "");
      if (!profile) return bot;
      const path = profile.defaultProjectPath?.split(/[\\/]/).filter(Boolean).at(-1);
      return {
        ...bot,
        ...(profile.avatar && { avatar: profile.avatar }),
        project: bot.project || path || "",
      };
    }),
  };
}
