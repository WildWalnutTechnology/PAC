import type { BotStore } from "./store.ts";

export const HOME_MAP = "omb-home:";
export const HOME_REVERSE = "omb-home-bot:";

export function currentHomeBot(store: BotStore, botId: string) {
  const id = botId && store.getSetting(HOME_REVERSE + botId);
  return id && store.getSetting(HOME_MAP + id) === botId && store.getBot(botId) ? id : undefined;
}

export function currentPacBot(store: BotStore, homeId: string) {
  const botId = store.getSetting(HOME_MAP + homeId);
  return botId && currentHomeBot(store, botId) === homeId ? botId : undefined;
}
