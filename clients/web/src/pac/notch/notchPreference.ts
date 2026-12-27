import { useLocalStorage } from "~/hooks/useLocalStorage";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";
import type { SettingsSearchItem } from "~/components/settings/settingsSearch";

export const NOTCH_SEARCH_ITEM: SettingsSearchItem = {
  id: "pac-notch",
  title: msg("Threads in the notch"),
  to: "/settings/appearance",
  searchTerms: [
    msg("beta macos menu bar dynamic island status glance top of screen"),
    msg`Notch`,
    msg`Floating capsule`,
    msg`Top notch`,
  ],
};

export function useNotchSetting() {
  return useLocalStorage("pac:threads-in-notch", import.meta.env.DEV, Schema.Boolean);
}
