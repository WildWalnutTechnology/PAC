import type { BotRoster } from "./botRoster";

export const EMPTY: BotRoster = { items: [], selected: null };
export const STORAGE_KEY = "pac.bots.roster.v1";

export function readStored(key: string): BotRoster {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") as Record<string, unknown>;
    const value = stored[key] as BotRoster | undefined;
    return value && Array.isArray(value.items) ? value : EMPTY;
  } catch {
    return EMPTY;
  }
}
