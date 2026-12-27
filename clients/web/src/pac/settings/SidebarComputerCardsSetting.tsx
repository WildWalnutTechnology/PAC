import { useGT, useMessages } from "gt-react";

import { SettingsRow } from "~/components/settings/settingsLayout";
import { Switch } from "~/components/ui/switch";

import {
  SIDEBAR_COMPUTER_CARDS_SEARCH_ITEM,
  SIDEBAR_COMPUTER_CARDS_SETTING_ID,
  useSidebarComputerCardsSetting,
} from "../shell/sidebarComputerCardsSetting";

export function SidebarComputerCardsSetting() {
  const gt = useGT();
  const m = useMessages();
  const [enabled, setEnabled] = useSidebarComputerCardsSetting();
  const title = m(SIDEBAR_COMPUTER_CARDS_SEARCH_ITEM.title);

  return (
    <SettingsRow
      id={SIDEBAR_COMPUTER_CARDS_SETTING_ID}
      devicePreference
      title={title}
      description={gt`Show computer cards and screen previews in the Chats and Work sidebars.`}
      control={
        <Switch
          aria-label={title}
          checked={enabled}
          onCheckedChange={(checked) => setEnabled(Boolean(checked))}
        />
      }
    />
  );
}
