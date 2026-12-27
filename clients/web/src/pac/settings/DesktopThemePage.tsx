import { useGT } from "gt-react";

import { useDesktopAppearanceKey } from "../desktop/desktopStore";
import { AppearancePanel } from "../desktop/AppearancePanel";
import { useDesktopAppearance } from "../desktop/appearanceStore";
import { usePacComputer } from "../usePacApi";
import { ScopeTag, SettingsPageBody } from "./ui";

/** 设置 → 桌面主题: the desktop's look for the computer chosen in the picker. */
export default function DesktopThemePage() {
  const gt = useGT();
  const { computer } = usePacComputer();
  const key = useDesktopAppearanceKey(computer?.environmentId ?? null);
  const appearance = useDesktopAppearance(key);
  return (
    <SettingsPageBody
      title={gt({
        context: "PAC settings section: wallpaper, accent, widgets and icons of the desktop",
      })`Desktop theme`}
      tag={<ScopeTag scope="client" computer={computer} />}
    >
      {computer !== null && key !== null ? (
        <div className="flex min-w-0 flex-col gap-3">
          <p className="wrap-anywhere text-pac-sm leading-5 text-muted-foreground">
            {gt`Desktop preview · ${{ computer: computer.label }}`}
          </p>
          <AppearancePanel
            key={key}
            variant="inline"
            computerKey={key}
            computerLabel={computer.label}
            appearance={appearance}
          />
        </div>
      ) : null}
    </SettingsPageBody>
  );
}
