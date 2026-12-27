import {
  DEFAULT_UNIFIED_SETTINGS,
  MAX_CODE_FONT_SIZE,
  MAX_INTERFACE_FONT_SIZE,
  MAX_PROMPT_FONT_SIZE,
  MAX_TERMINAL_FONT_SIZE,
  MIN_CODE_FONT_SIZE,
  MIN_INTERFACE_FONT_SIZE,
  MIN_PROMPT_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
} from "@t3tools/contracts/settings";
import { useGT } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { useState } from "react";

import { CodeFontPreview, TerminalFontPreview } from "~/components/settings/SettingsFontPreviews";
import { SettingResetButton } from "~/components/settings/settingsLayout";
import { FontSmoothingRow, useSeparateFonts } from "~/components/settings/TypographySettings";
import { Switch } from "~/components/ui/switch";
import { updateClientSettings, useClientSettings } from "~/hooks/useSettings";
import { FontControls } from "./FontControls";
import { SettingsBlock, SettingsLine } from "./ui";

const defaults = DEFAULT_UNIFIED_SETTINGS;

export function AppearanceFonts() {
  const gt = useGT();
  const settings = useClientSettings();
  const { separate, setSeparate, switchId } = useSeparateFonts();
  const [showExamples, setShowExamples] = useState(false);

  function fontRow(
    id: string,
    label: string,
    sizeLabel: string,
    family: "fontFamilySans" | "fontFamilyComposer" | "fontFamilyCode" | "fontFamilyTerminal",
    size: "fontSizeInterface" | "fontSizePrompt" | "fontSizeCode" | "fontSizeTerminal",
    range: readonly [number, number],
    resetLabel: string,
  ) {
    const mono = family === "fontFamilyCode" || family === "fontFamilyTerminal";
    const fallback = mono ? gt`System monospace` : gt`System default`;
    return (
      <SettingsLine
        id={id}
        title={
          <span className="inline-flex items-center gap-1">
            {label}
            {(settings[family] !== defaults[family] || settings[size] !== defaults[size]) && (
              <SettingResetButton
                ariaLabel={resetLabel}
                onClick={() =>
                  void updateClientSettings({ [family]: defaults[family], [size]: defaults[size] })
                }
              />
            )}
          </span>
        }
        control={
          <FontControls
            familyLabel={label}
            defaultFamily={
              family === "fontFamilyComposer" ? settings.fontFamilySans || fallback : fallback
            }
            selectedFamily={settings[family]}
            requireMonospace={mono}
            onFamilyChange={(value) => void updateClientSettings({ [family]: value })}
            sizeLabel={sizeLabel}
            size={settings[size]}
            range={range}
            onSizeChange={(value) => void updateClientSettings({ [size]: value })}
          />
        }
      />
    );
  }
  return (
    <SettingsBlock id="fonts" title={gt`Fonts`}>
      <div className="mt-1 mb-2 rounded-pac-card border border-foreground/10 bg-card">
        <div className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-1 p-2 pl-4">
          <span className="text-pac-sm font-medium text-muted-foreground">{gt`Font preview`}</span>
          <input
            className="min-w-[min(100%,12rem)] flex-1 rounded-md bg-transparent px-1.5 py-1 leading-relaxed text-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            style={{
              fontSize: "var(--font-size-prompt)",
              fontFamily: "var(--font-composer, var(--font-sans))",
            }}
            aria-label={gt`Prompt font preview`}
            defaultValue={gt`Help me review these changes.`}
            spellCheck={false}
          />
          <button
            type="button"
            className="inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2 text-pac-sm font-medium text-muted-foreground hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring pointer-coarse:min-h-11"
            aria-expanded={showExamples}
            onClick={() => setShowExamples(!showExamples)}
          >
            {gt`Code and terminal preview`}
            <ChevronDownIcon
              aria-hidden
              className={showExamples ? "size-3.5 rotate-180" : "size-3.5"}
            />
          </button>
        </div>
        {showExamples && (
          <div className="min-w-0 border-t border-foreground/8 px-3 py-2">
            <CodeFontPreview />
            <TerminalFontPreview
              family={separate ? settings.fontFamilyTerminal : settings.fontFamilyCode}
              size={separate ? settings.fontSizeTerminal : settings.fontSizeCode}
            />
          </div>
        )}
      </div>
      {fontRow(
        "interface-font",
        gt`Interface font`,
        gt`Interface font size`,
        "fontFamilySans",
        "fontSizeInterface",
        [MIN_INTERFACE_FONT_SIZE, MAX_INTERFACE_FONT_SIZE],
        gt`Reset interface font to default`,
      )}
      {fontRow(
        "code-font",
        gt`Code font`,
        gt`Code font size`,
        "fontFamilyCode",
        "fontSizeCode",
        [MIN_CODE_FONT_SIZE, MAX_CODE_FONT_SIZE],
        gt`Reset code font to default`,
      )}
      <SettingsLine
        id={switchId}
        title={gt`Separate fonts`}
        description={
          separate ? undefined : gt`Prompts follow the interface. The terminal follows code.`
        }
        control={
          <Switch
            aria-label={gt`Separate fonts`}
            checked={separate}
            onCheckedChange={(checked) => setSeparate(Boolean(checked))}
          />
        }
      />
      {separate && (
        <>
          {fontRow(
            "prompt-font",
            gt`Prompt font`,
            gt`Prompt font size`,
            "fontFamilyComposer",
            "fontSizePrompt",
            [MIN_PROMPT_FONT_SIZE, MAX_PROMPT_FONT_SIZE],
            gt`Reset prompt font to default`,
          )}
          {fontRow(
            "terminal-font",
            gt`Terminal font`,
            gt`Terminal font size`,
            "fontFamilyTerminal",
            "fontSizeTerminal",
            [MIN_TERMINAL_FONT_SIZE, MAX_TERMINAL_FONT_SIZE],
            gt`Reset terminal font to default`,
          )}
        </>
      )}
      <FontSmoothingRow />
    </SettingsBlock>
  );
}
