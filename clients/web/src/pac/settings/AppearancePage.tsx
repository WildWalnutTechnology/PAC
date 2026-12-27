import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { CheckIcon, ImagesIcon, PaletteIcon } from "lucide-react";
import { useState } from "react";

import {
  AppearanceContrastSlider,
  AppearanceSettingsPanel,
  GlassOpacityRow,
} from "~/components/settings/AppearanceSettingsPanel";
import { Switch } from "~/components/ui/switch";
import { useClientSettings, updateClientSettings } from "~/hooks/useSettings";
import { useTheme } from "~/hooks/useTheme";

import { pacPagePath } from "../pages.logic";
import { usePacCompact } from "../shell/pacPhone";
import { usePacComputer } from "../usePacApi";
import { contrastLevel, CONTRAST_VALUES } from "./data.logic";
import { SettingsGroup, SettingsLink, SettingsTile } from "./PhoneSettingsRows";
import { panelModule, SettingsPanel } from "./panels";
import { AppearanceFonts } from "./AppearanceFonts";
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

const APPEARANCE_TABS = ["interface", "desktop", "themes"] as const;
type AppearanceTab = (typeof APPEARANCE_TABS)[number];

const desktop = panelModule(() => import("./DesktopThemePage"));
const themes = panelModule(() => import("../themes/ThemeStorePage"));
/** PAC App · 外观: how the App looks, and the look of the desktop it shows. */
export default function AppearancePage({ rest }: PacSettingsPageProps) {
  const gt = useGT();
  const navigate = useNavigate();
  const phone = usePacCompact();
  const [head = ""] = rest.split("/");
  const tab: AppearanceTab = APPEARANCE_TABS.find((candidate) => candidate === head) ?? "interface";
  const title = gt({
    context: "PAC settings section: colours, fonts and the desktop theme",
  })`Appearance`;
  if (phone) {
    if (tab === "desktop") return <SettingsPanel panel={desktop} />;
    if (tab === "themes") return <SettingsPanel panel={themes} />;
    return <PhoneAppearance />;
  }
  return (
    <SettingsPageChrome
      title={title}
      tabs={
        <SettingsTabs
          label={gt`Appearance sections`}
          value={tab}
          tabs={[
            { id: "interface", label: gt`Interface` },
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
        <InterfaceTab />
      )}
    </SettingsPageChrome>
  );
}

function PhoneAppearance() {
  const gt = useGT();
  const navigate = useNavigate();
  const { appearanceMode, setAppearanceMode, resolvedTheme } = useTheme();
  const followSystem = gt`Follow system`;
  return (
    <SettingsPageBody title={gt`Appearance`}>
      <SettingsBlock id="colour-mode">
        <div data-phone-setting-themes="" role="group" aria-label={gt`Colour mode`}>
          {(["light", "dark"] as const).map((mode) => (
            <button
              type="button"
              key={mode}
              aria-pressed={mode === resolvedTheme}
              onClick={() => setAppearanceMode(mode)}
            >
              <span aria-hidden data-phone-setting-theme={mode}>
                <span />
                <strong>{gt`Chat`}</strong>
                <span />
                <span />
                <span />
              </span>
              {mode === "light" ? gt`Light` : gt`Dark`}
              <span
                aria-hidden
                className="grid size-6 place-items-center rounded-full border border-muted-foreground/60 bg-card"
              >
                {mode === resolvedTheme && <CheckIcon size={16} />}
              </span>
            </button>
          ))}
        </div>
        <SettingsLine
          title={followSystem}
          control={
            <Switch
              aria-label={followSystem}
              checked={appearanceMode === "system"}
              onCheckedChange={(checked) => setAppearanceMode(checked ? "system" : resolvedTheme)}
            />
          }
        />
        <ContrastSetting />
        <GlassOpacityRow />
      </SettingsBlock>
      <AppearanceFonts />
      <SettingsGroup>
        <SettingsLink
          icon={<SettingsTile icon={ImagesIcon} tone="red" />}
          label={gt`Desktop wallpaper`}
          onClick={() => void navigate({ to: pacPagePath("settings", "appearance/desktop") })}
        />
        <SettingsLink
          icon={<SettingsTile icon={PaletteIcon} tone="violet" />}
          label={gt`Theme store`}
          onClick={() => void navigate({ to: pacPagePath("settings", "appearance/themes") })}
        />
      </SettingsGroup>
      <AppearanceSettingsPanel />
    </SettingsPageBody>
  );
}

function InterfaceTab() {
  const gt = useGT();
  const { computer } = usePacComputer();
  const { appearanceMode, setAppearanceMode } = useTheme();
  return (
    <SettingsPageBody title={gt`Appearance`} tag={<ScopeTag scope="client" computer={computer} />}>
      <SettingsBlock id="colour-mode" title={gt`Colours`}>
        <SettingsLine
          title={gt`Colour mode`}
          control={
            <Segmented
              label={gt`Colour mode`}
              value={appearanceMode}
              options={[
                { value: "system", label: gt`System` },
                { value: "light", label: gt`Light` },
                { value: "dark", label: gt`Dark` },
              ]}
              onChange={(mode) => setAppearanceMode(mode)}
            />
          }
        />
        <ContrastSetting />
        <GlassOpacityRow />
      </SettingsBlock>
      <AppearanceFonts />
      <AppearanceSettingsPanel />
    </SettingsPageBody>
  );
}

function ContrastSetting() {
  const gt = useGT();
  const { appearanceContrast } = useClientSettings();
  const [editing, setEditing] = useState(false);
  const level = contrastLevel(appearanceContrast);
  const custom = editing || appearanceContrast !== CONTRAST_VALUES[level];
  return (
    <SettingsLine
      id="setting-appearance-contrast"
      title={gt`Contrast`}
      description={gt`High contrast darkens text and borders, for bright surroundings.`}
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
