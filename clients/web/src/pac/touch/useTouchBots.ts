import { useHomeLooks } from "../bots/useHomeLooks";
import { createBotActivityHook } from "../bots/homeActivity";
import { usePacApi, usePacResource } from "../usePacApi";
import { touchBotActivity, type TouchBot } from "./botActivity";

const useTouchActivity = createBotActivityHook(touchBotActivity);

export function useTouchBots(active = true) {
  const api = usePacApi();
  const live = useTouchActivity(active ? api : null);
  const list = usePacResource<{ bots: TouchBot[] }>(null, {
    reuseMs: 15_000,
    persist: false,
  });
  const looks = useHomeLooks(active ? api : null);
  const data = live ?? list.data;
  return {
    ...list,
    data: data && {
      bots: data.bots.map((bot) => {
        const avatar = looks.get(bot.homeId ?? bot.botId);
        return {
          ...bot,
          ...(avatar && { avatar }),
          ...(bot.homeId && { homeLook: { id: bot.homeId } }),
        };
      }),
    },
    liveUnread: live?.bots.filter((bot) => bot.unread).length,
  };
}
