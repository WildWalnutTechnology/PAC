import { appName } from "../appNames";
import {
  PAC_BOT_MENTION_KIND,
  parseBotMention,
  PAC_THEME_MENTION_ID,
  PAC_THEME_MENTION_KIND,
  PAC_APP_MENTION_KIND,
  PAC_CREATE_APP_ID,
  PAC_DEVICE_MENTION_KIND,
  PAC_HERE_MENTION_ID,
  PAC_HERE_MENTION_KIND,
  PAC_LOCAL_MENTION_ID,
  pacAppMentionAppId,
  pacAppMentionId,
  pacDeviceMentionId,
  pacDeviceMentionSlug,
} from "@t3tools/pac-contracts";
import { BotIcon, PaletteIcon } from "lucide-react";
import { themeCommand } from "../themes/themeCommand";
import { useGT } from "gt-react";
import type { ReactElement } from "react";

import type { ComposerCommandItem } from "~/components/chat/ComposerCommandMenu";
import { ContextChip, ContextChipLabel } from "~/components/ContextChip";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { formatAssistantCitationForComposer } from "~/composer-logic";
import { formatInlineContextReference } from "@t3tools/client-runtime/composer-editor/inline-context-references";

import { PAC_APP_IDS } from "../desktop/desktop.logic";
import { useDesktopStore } from "../desktop/desktopStore";
import { DesktopGlyph } from "../desktop/glyphs";
import { usePacComputerLinks } from "../workspace/useComputerLink";
import { PacOsIcon, PacPlaceIcon } from "../workspace/PlaceIcon";

/** A PAC pick replaces the typed query. Native commands and skills have their own handlers. */
export function pacMentionReplacement(item: ComposerCommandItem): string | null {
  if (item.type === "pac-bot" && parseBotMention(item.id))
    return `${formatInlineContextReference({ kind: PAC_BOT_MENTION_KIND, contextId: item.id, label: item.label })} `;
  if (item.type === "pac-capability") {
    // A catalog key isn't a provider slash command. Keep it readable on older ACO versions too.
    return `${item.kind === "mcp" ? "MCP" : "Skill"} ${JSON.stringify(item.key)} `;
  }
  if (item.type === "pac-theme") return `${themeCommand(item.label)} `;
  if (item.type === "pac-device") {
    const contextId = pacDeviceMentionId(item.slug, item.deviceId);
    if (contextId === null) return null;
    return `${formatInlineContextReference({ kind: PAC_DEVICE_MENTION_KIND, contextId, label: item.label })} `;
  }
  if (item.type === "pac-here") {
    const contextId = item.id === PAC_LOCAL_MENTION_ID ? PAC_LOCAL_MENTION_ID : PAC_HERE_MENTION_ID;
    return `${formatInlineContextReference({ kind: PAC_HERE_MENTION_KIND, contextId, label: item.label })} `;
  }
  if (item.type === "pac-app") {
    const contextId = pacAppMentionId(item.appId);
    if (contextId === null) return null;
    return `${formatInlineContextReference({ kind: PAC_APP_MENTION_KIND, contextId, label: item.label })} `;
  }
  if (item.type === "pac-output") return formatAssistantCitationForComposer(item.citation);
  return null;
}

/** A mentioned device, in the composer and in sent messages; its system from the link state. */
function PacDeviceMentionChip(props: {
  readonly contextId: string | undefined;
  readonly label: string;
  readonly copyMarkdown?: string | undefined;
}) {
  const gt = useGT();
  const slug = props.contextId === undefined ? null : pacDeviceMentionSlug(props.contextId);
  const links = usePacComputerLinks();
  const device =
    slug === null
      ? undefined
      : Object.values(links)
          .flatMap((state) => state?.devices ?? [])
          .find((candidate) => candidate.slug === slug);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <ContextChip
            kind="environment"
            tabIndex={0}
            aria-label={gt`Computer, ${{ label: props.label }}`}
            data-markdown-copy={props.copyMarkdown}
            data-pac-device-mention={slug ?? undefined}
          >
            <PacOsIcon os={device?.os ?? null} />
            <ContextChipLabel>{props.label}</ContextChipLabel>
          </ContextChip>
        }
      />
      <TooltipPopup side="top">
        {slug === null ? gt`Computer` : gt`The Agent works on this computer over ssh ${{ slug }}`}
      </TooltipPopup>
    </Tooltip>
  );
}

/** A mention of the computer the session runs on. */
function PacHereMentionChip(props: {
  readonly local: boolean;
  readonly label: string;
  readonly copyMarkdown?: string | undefined;
}) {
  const gt = useGT();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <ContextChip
            kind="environment"
            tabIndex={0}
            aria-label={gt`Computer, ${{ label: props.label }}`}
            data-markdown-copy={props.copyMarkdown}
            data-pac-here-mention=""
          >
            <PacPlaceIcon kind={props.local ? "device" : "cloud"} os={null} />
            <ContextChipLabel>{props.label}</ContextChipLabel>
          </ContextChip>
        }
      />
      <TooltipPopup side="top">
        {props.local
          ? gt`Local Agent`
          : gt`The Agent works here, on the cloud computer this session runs on`}
      </TooltipPopup>
    </Tooltip>
  );
}

/** Built-in entries have their own glyph; installed apps fall back to the manifest icon. */
export function pacAppGlyphKind(appId: string) {
  if (appId === PAC_CREATE_APP_ID) return "create-app" as const;
  return appId === PAC_APP_IDS.computer ? ("computer" as const) : ("app" as const);
}

/** A mentioned app; its icon from any cloud computer's installed apps. */
function PacAppMentionChip(props: {
  readonly contextId: string | undefined;
  readonly label: string;
  readonly copyMarkdown?: string | undefined;
}) {
  const gt = useGT();
  const appId = props.contextId === undefined ? null : pacAppMentionAppId(props.contextId);
  const label = appId ? appName(appId, props.label) : props.label;
  const icon = useDesktopStore((store) => {
    if (appId === null || appId === PAC_CREATE_APP_ID) return undefined;
    for (const cache of Object.values(store.byComputer)) {
      const app = cache.apps?.find((candidate) => candidate.id === appId);
      if (app) return app.icon;
    }
    return undefined;
  });
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <ContextChip
            kind="environment"
            tabIndex={0}
            aria-label={gt`App, ${{ label }}`}
            data-markdown-copy={props.copyMarkdown}
            data-pac-app-mention={appId ?? undefined}
          >
            <DesktopGlyph
              kind={pacAppGlyphKind(appId ?? "")}
              appId={appId ?? ""}
              icon={icon}
              size={14}
            />
            <ContextChipLabel>{label}</ContextChipLabel>
          </ContextChip>
        }
      />
      <TooltipPopup side="top">
        {appId === PAC_CREATE_APP_ID
          ? gt`Describe the app you want to build in this workspace.`
          : appId === PAC_APP_IDS.computer
            ? gt`Agent computer · VNC`
            : gt`The Agent uses this app on the cloud computer`}
      </TooltipPopup>
    </Tooltip>
  );
}

/**
 * PAC kinds the context chip registries do not know: they reach the fallback, which asks here
 * first. null leaves the upstream "unavailable" chip.
 */
export function pacContextReferenceChip(input: {
  readonly kind: string;
  readonly contextId?: string | undefined;
  readonly label: string;
  readonly copyMarkdown?: string | undefined;
}): ReactElement | null {
  if (input.kind === PAC_BOT_MENTION_KIND && parseBotMention(input.contextId ?? ""))
    return (
      <ContextChip
        kind="environment"
        aria-label={input.label}
        data-markdown-copy={input.copyMarkdown}
      >
        <BotIcon aria-hidden size={14} />
        <ContextChipLabel>@{input.label}</ContextChipLabel>
      </ContextChip>
    );
  if (input.kind === PAC_THEME_MENTION_KIND && input.contextId === PAC_THEME_MENTION_ID) {
    return (
      <ContextChip
        kind="environment"
        aria-label={input.label}
        data-markdown-copy={input.copyMarkdown}
        data-pac-theme-command=""
      >
        <PaletteIcon aria-hidden size={14} />
        <ContextChipLabel>{input.label}</ContextChipLabel>
      </ContextChip>
    );
  }
  if (input.kind === PAC_HERE_MENTION_KIND) {
    return (
      <PacHereMentionChip
        local={input.contextId === PAC_LOCAL_MENTION_ID}
        label={input.label}
        copyMarkdown={input.copyMarkdown}
      />
    );
  }
  if (input.kind === PAC_APP_MENTION_KIND) {
    return (
      <PacAppMentionChip
        contextId={input.contextId}
        label={input.label}
        copyMarkdown={input.copyMarkdown}
      />
    );
  }
  if (input.kind !== PAC_DEVICE_MENTION_KIND) return null;
  return (
    <PacDeviceMentionChip
      contextId={input.contextId}
      label={input.label}
      copyMarkdown={input.copyMarkdown}
    />
  );
}
