import type { ChatWidth, HtmlPreviewWidth } from "@t3tools/contracts/settings";
import { useGT } from "gt-react";

import { InterfaceAdvancedRows } from "~/components/settings/AppearanceSettingsPanel";
import { SettingsGroup } from "~/components/settings/SettingsGroup";
import { useSettingsSearchTargetId } from "~/components/settings/settingsLayout";
import { SidebarRowLayoutRow } from "~/components/settings/SidebarRowLayoutRow";
import { ThreadDetailsItemsRow } from "~/components/settings/ThreadDetailsItemsRow";
import { WordWrapRow } from "~/components/settings/TypographySettings";
import { Switch } from "~/components/ui/switch";
import { updateClientSettings, useClientSettings } from "~/hooks/useSettings";

import { CollapsibleSettingsBlock, Segmented, SettingsBlock, SettingsLine } from "./ui";

const ADVANCED_TARGETS: readonly string[] = [
  "panel-animations",
  "environment-identification",
  "composer-context",
];

const COLUMN_PERCENT: Record<ChatWidth, number> = { comfortable: 56, wide: 76, full: 94 };

/** Desktop · 外观 · 对话: how wide a chat is and what it shows. */
export function AppearanceChat() {
  const gt = useGT();
  const settings = useClientSettings();
  const targetId = useSettingsSearchTargetId();
  const sharedWidth = gt`Use the same right panel width in every thread`;
  const chatWidth = gt`Chat width`;
  const previewWidth = gt`HTML preview width`;
  return (
    <>
      <SettingsBlock
        id="appearance-interface"
        title={gt({ context: "PAC settings group: chat, HTML preview and panel widths" })`Width`}
      >
        <div data-pac-settings-row="preview">
          <WidthPreview chat={settings.chatWidth} html={settings.htmlPreviewWidth} />
        </div>
        <SettingsLine
          id="chat-width"
          title={chatWidth}
          control={
            <Segmented<ChatWidth>
              label={chatWidth}
              value={settings.chatWidth}
              options={[
                { value: "comfortable", label: gt`Comfortable` },
                { value: "wide", label: gt`Wide` },
                { value: "full", label: gt({ context: "chat width" })`Full` },
              ]}
              onChange={(value) => void updateClientSettings({ chatWidth: value })}
            />
          }
        />
        <SettingsLine
          id="html-preview-width"
          title={previewWidth}
          control={
            <Segmented<HtmlPreviewWidth>
              label={previewWidth}
              value={settings.htmlPreviewWidth}
              options={[
                { value: "chat", label: gt({ context: "HTML preview width" })`Match chat` },
                { value: "wide", label: gt`Wide` },
                { value: "full", label: gt({ context: "chat width" })`Full` },
              ]}
              onChange={(value) => void updateClientSettings({ htmlPreviewWidth: value })}
            />
          }
        />
        <SettingsLine
          id="shared-panel-width"
          title={sharedWidth}
          description={gt`When off, each thread remembers its own width.`}
          control={
            <Switch
              aria-label={sharedWidth}
              checked={settings.sharedPanelWidth}
              onCheckedChange={(checked) =>
                void updateClientSettings({ sharedPanelWidth: Boolean(checked) })
              }
            />
          }
        />
      </SettingsBlock>
      <MessageAppearance />
      <CollapsibleSettingsBlock
        title={gt`Advanced`}
        description={gt`Panel animations, environment identification and composer context`}
        {...(targetId !== null && ADVANCED_TARGETS.includes(targetId)
          ? { revealTarget: targetId }
          : {})}
      >
        <SettingsGroup>
          <InterfaceAdvancedRows />
        </SettingsGroup>
      </CollapsibleSettingsBlock>
    </>
  );
}

export function MessageAppearance({ phone = false }: { readonly phone?: boolean }) {
  const gt = useGT();
  const settings = useClientSettings();
  const effort = gt`Effort display`;
  const math = gt`Render math`;
  return (
    <>
      <SettingsBlock title={gt({ context: "PAC settings group" })`What to show`}>
        {!phone && <ThreadDetailsItemsRow />}
        {!phone && <SidebarRowLayoutRow />}
        <SettingsLine
          id="effort-display"
          title={effort}
          control={
            <Segmented
              label={effort}
              value={settings.effortDisplay}
              options={[
                { value: "label", label: gt({ context: "show effort as a word" })`Word` },
                { value: "bars", label: gt({ context: "show effort as bars" })`Bars` },
              ]}
              onChange={(value) => void updateClientSettings({ effortDisplay: value })}
            />
          }
        />
      </SettingsBlock>
      <SettingsBlock title={gt({ context: "PAC settings group" })`Messages and code`}>
        <SettingsLine
          id="math-rendering"
          title={math}
          description={gt`Show LaTeX source as typeset formulas.`}
          control={
            <Switch
              aria-label={math}
              checked={settings.mathRenderingEnabled}
              onCheckedChange={(checked) =>
                void updateClientSettings({ mathRenderingEnabled: Boolean(checked) })
              }
            />
          }
        />
        <WordWrapRow />
      </SettingsBlock>
    </>
  );
}

/** A miniature chat window that follows the two width settings below it. */
function WidthPreview(props: { readonly chat: ChatWidth; readonly html: HtmlPreviewWidth }) {
  const gt = useGT();
  const chat = COLUMN_PERCENT[props.chat];
  const html = props.html === "chat" ? chat : Math.max(chat, COLUMN_PERCENT[props.html]);
  const column = "transition-[width] duration-200 motion-reduce:transition-none";
  const bar = "h-1.25 rounded-full bg-foreground/14";
  return (
    <div
      aria-hidden
      className="flex h-44 overflow-hidden rounded-xl border border-foreground/10 bg-background text-xs leading-4.5"
    >
      <div className="flex w-1/6 flex-col gap-2.5 bg-foreground/5 px-3 py-4">
        <span className={bar + " w-2/3"} />
        <span className={bar} />
        <span className={bar + " w-5/6"} />
        <span className={bar} />
      </div>
      <div className="flex min-w-0 flex-1 flex-col items-center gap-2 py-3.5">
        <div className={column + " flex flex-col gap-2"} style={{ width: `${chat}%` }}>
          <span className="h-4.5 w-2/5 self-end rounded-md bg-foreground/8" />
          <span className={bar + " w-11/12"} />
          <span className={bar + " w-2/3"} />
        </div>
        <div
          className={
            column +
            " flex min-h-0 flex-1 items-center justify-center rounded-md border border-pac-chart-blue/30 bg-pac-chart-blue/8 text-pac-chart-blue"
          }
          style={{ width: `${html}%` }}
        >
          {gt({ context: "label in the chat width illustration" })`HTML preview`}
        </div>
        <div
          className={column + " h-6 shrink-0 rounded-lg border border-foreground/16"}
          style={{ width: `${chat}%` }}
        />
      </div>
      <div className="flex w-[22%] items-center justify-center border-l border-foreground/10 px-2 text-center text-muted-foreground">
        {gt({ context: "label in the chat width illustration" })`Right panel`}
      </div>
    </div>
  );
}
