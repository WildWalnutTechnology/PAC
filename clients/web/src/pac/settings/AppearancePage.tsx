


import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";

import { useState } from "react";

import { AppearanceContrastSlider, GlassOpacityRow } from "~/components/settings/AppearanceSettingsPanel";

import { useClientSettings, updateClientSettings } from "~/hooks/useSettings";


import { pacPagePath } from "../pages.logic";

import { usePacComputer } from "../usePacApi";
import { contrastLevel, CONTRAST_VALUES } from "./data.logic";

import { panelModule, SettingsPanel } from "./panels";
import { AppearanceChat } from "./AppearanceChat";
import { AppearanceFonts } from "./AppearanceFonts";
import { ColourModeCards } from "./ColourModeCards";
import type { PacSettingsPageProps } from "./index";
import {
  ScopeTag,
  Segmented,
  SettingsBlock,
  SettingsLine,
  SettingsPageBody,
  SettingsPageChrome,
  SettingsTabs,
} from "./ui";

const APPEARANCE_TABS = ["interface", "chat", "desktop", "themes"] as const;
type AppearanceTab = (typeof APPEARANCE_TABS)[number];

const desktop = panelModule(() => import("./DesktopThemePage"));
const themes = panelModule(() => import("../themes/ThemeStorePage"));
/** PAC App · 外观: how the App looks, and the look of the desktop it shows. */
export default function AppearancePage({ rest }: PacSettingsPageProps) {
  const gt = useGT();
  const navigate = useNavigate();

  const [head = ""] = rest.split("/");
  const tab: AppearanceTab = APPEARANCE_TABS.find((candidate) => candidate === head) ?? "interface";
  const title = gt({
    context: "PAC settings section: colours, fonts and the desktop theme",
  })`Appearance`;

  return (
    <SettingsPageChrome
      title={title}
      tabs={
        <SettingsTabs
          label={gt`Appearance sections`}
          value={tab}
          tabs={[
            { id: "interface", label: gt`Colours & fonts` },
            { id: "chat", label: gt`Chat` },
            { id: "desktop", label: gt`Desktop theme`, preload: desktop.preload },
            {
              id: "themes",
              preload: themes.preload,
              label: gt({ context: "PAC settings tab: the theme store" })`Theme store`,
            },
          ]}
          onChange={(next) =>
            void navigate({ to: pacPagePath("settings", `appearance/${next}`), replace: true })
          }
        />
      }
    >
      {tab === "desktop" ? (
        <SettingsPanel panel={desktop} />
      ) : tab === "themes" ? (
        <SettingsPanel panel={themes} />
      ) : (
        <InterfaceTab chat={tab === "chat"} />
      )}
    </SettingsPageChrome>
  );
}

function InterfaceTab({ chat }: { readonly chat: boolean }) {
  const gt = useGT();
  const { computer } = usePacComputer();
  return (
    <SettingsPageBody title={gt`Appearance`} tag={<ScopeTag scope="client" computer={computer} />}>
      {chat ? (
        <AppearanceChat />
      ) : (
        <>
          <SettingsBlock id="colour-mode" title={gt`Colours`}>
            <ColourModeCards />
            <ContrastSetting />
            <GlassOpacityRow />
          </SettingsBlock>
          <AppearanceFonts cards />
        </>
      )}
    </SettingsPageBody>
  );
}

function ContrastSetting({ description }: { readonly description?: string }) {
  const gt = useGT();
  const { appearanceContrast } = useClientSettings();
  const [editing, setEditing] = useState(false);
  const level = contrastLevel(appearanceContrast);
  const custom = editing || appearanceContrast !== CONTRAST_VALUES[level];
  return (
    <SettingsLine
      id="setting-appearance-contrast"
      title={gt`Contrast`}
      description={description}
      control={
        <div className="flex max-w-full flex-col items-end gap-2">
          <Segmented
            label={gt`Contrast`}
            value={custom ? "custom" : level}
            options={[
              { value: "standard", label: gt`Standard` },
              { value: "high", label: gt`High` },
              { value: "custom", label: gt`Custom` },
            ]}
            onChange={(next) => {
              setEditing(next === "custom");
              if (next !== "custom")
                void updateClientSettings({ appearanceContrast: CONTRAST_VALUES[next] });
            }}
          />
          {custom && <AppearanceContrastSlider />}
        </div>
      }
    />
  );
}
