import { useGT, useMessages } from "gt-react";
import { ScopeTag, SettingsLine, SettingsPageBody } from "../settings/ui";
import { Switch } from "~/components/ui/switch";
import { NOTCH_SEARCH_ITEM, useNotchSetting } from "./notchPreference";

export default function NotchPage() {
  const [enabled, setEnabled] = useNotchSetting();
  const gt = useGT();
  const m = useMessages();
  const title = m(NOTCH_SEARCH_ITEM.title);
  return (
    <SettingsPageBody title={gt`Notch`} tag={<ScopeTag scope="client" computer={null} />}>
      <SettingsLine
        id={NOTCH_SEARCH_ITEM.id}
        title={title}
        description={gt`Hover at the edge of the screen to see agent usage and session activity.`}
        control={<Switch checked={enabled} onCheckedChange={setEnabled} aria-label={title} />}
      />
    </SettingsPageBody>
  );
}
