import * as Schema from "effect/Schema";
import { msg } from "gt-react";

import type { SettingsSearchItem } from "~/components/settings/settingsSearch";
import { useLocalStorage } from "~/hooks/useLocalStorage";

export const SIDEBAR_COMPUTER_CARDS_STORAGE_KEY = "pac:sidebar-computer-cards";
export const SIDEBAR_COMPUTER_CARDS_SETTING_ID = "sidebar-computer-cards";

export const SIDEBAR_COMPUTER_CARDS_SEARCH_ITEM: SettingsSearchItem = {
  id: SIDEBAR_COMPUTER_CARDS_SETTING_ID,
  title: msg("Sidebar computer cards"),
  to: "/settings/labs",
  searchTerms: [msg("beta sidebar computers devices screen preview cards hide show work chats")],
};

export function useSidebarComputerCardsSetting() {
  return useLocalStorage(SIDEBAR_COMPUTER_CARDS_STORAGE_KEY, false, Schema.Boolean);
}
