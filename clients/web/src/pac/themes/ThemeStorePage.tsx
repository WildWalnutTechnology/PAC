import { BotAvatar } from "@pac/mascot";
import { useGT, useLocale } from "gt-react";
import {
  CheckIcon,
  DownloadIcon,
  FileUpIcon,
  Loader2Icon,
  PaletteIcon,
  Trash2Icon,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { toastManager } from "~/components/ui/toast";
import { cn } from "~/lib/utils";

import { useDesktopAppearanceKey } from "../desktop/desktopStore";
import { accentColor } from "../desktop/appearance.logic";
import { DesktopGlyph } from "../desktop/glyphs";
import "../desktop/pacDesktop.css";
import {
  ApplicationsIcon,
  BotsIcon,
  ChatsIcon,
  DesktopIcon,
  FilesIcon,
  SpaceIcon,
  WorkspaceIcon,
} from "../shell/icons";
import { usePacSpaceEnabled } from "../spaceFeature";
import { ThemeLogo } from "../shell/ThemeLogo";
import { SkeuoRailIcon } from "./SkeuoRailIcon";
import { PillButton, ScopeTag, SettingsBlock, SettingsPageBody } from "../settings/ui";
import { usePacComputer } from "../usePacApi";
import exampleXml from "./example.pactheme.xml?raw";
import { themeCommand } from "./themeCommand";
import { useCreateThemeDraft } from "./useCreateThemeDraft";
import { ThemeIconImage } from "./ThemeIconImage";
import {
  localized,
  MAX_THEME_BYTES,
  themeContents,
  themeFileName,
  themeIconFor,
  type PacTheme,
  type RailSlot,
} from "./theme.logic";
import {
  applyTheme,
  THEME_3D_ID,
  clearTheme,
  importThemeXml,
  loadImportedThemes,
  removeTheme,
  useActiveThemeId,
  useInstalledThemes,
  useIs3DTheme,
  type ImportResult,
  type InstalledTheme,
} from "./themeStore";

const PREVIEW_RAIL = [
  ["chats", ChatsIcon],
  ["bots", BotsIcon],
  ["work", WorkspaceIcon],
  ["space", SpaceIcon],
  ["files", FilesIcon],
  ["create", ApplicationsIcon],
  ["desktop", DesktopIcon],
] as const satisfies readonly (readonly [RailSlot, typeof ChatsIcon])[];

const FEATURED_APPS = ["files", "browser", "terminal", "app-center"] as const;

function download(name: string, xml: string) {
  const url = URL.createObjectURL(new Blob([xml], { type: "application/xml" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/**
 * 设置 → 外观 → 主题商店: themes that redraw the sidebar and desktop icons and the
 * Agents' looks. Imported themes use the XML format in docs/theme-xml.md.
 */
export default function ThemeStorePage() {
  const gt = useGT();
  const locale = useLocale();
  const { computer } = usePacComputer();
  const key = useDesktopAppearanceKey(computer?.environmentId ?? null);
  const { themes, ready } = useInstalledThemes();
  const activeId = useActiveThemeId();
  const create = useCreateThemeDraft();
  const label = gt({ context: "PAC Work command to design a theme" })`Create theme`;
  const base = useIs3DTheme() ? THEME_3D_ID : "pac-default";
  const prompt = gt`Help me create a PAC theme based on ${{ base }}. Ask me about the style first, then design the logo, icons, Agents, widgets and light and dark colors together. Validate the theme and give me an importable .pactheme.xml file in this project.`;
  const [importing, setImporting] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads imported themes from IndexedDB
  useEffect(() => {
    void loadImportedThemes();
  }, []);

  const problemText = (problem: Extract<ImportResult, { ok: false }>["problem"]): string => {
    switch (problem.code) {
      case "too-large":
        return gt`The file is larger than 20 MB.`;
      case "not-xml":
        return gt`The file is not valid XML.`;
      case "not-theme":
        return gt`This XML file is not a PAC theme.`;
      case "format":
        return gt`This theme uses format ${{ format: problem.format }}, which this App cannot read yet.`;
      case "missing":
        return problem.what === "id"
          ? gt`The theme has no id attribute.`
          : gt`The theme has no name.`;
      case "bad-id":
        return gt`The theme id may only use lower-case letters, digits and dashes.`;
      case "empty":
        return gt`This theme has no supported settings.`;
      case "builtin-id":
        return gt`A built-in theme already uses this id. Give the theme its own id.`;
      case "storage":
        return gt`This device has no room left to keep it.`;
    }
  };

  const importFile = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_THEME_BYTES) {
      toastManager.add({
        type: "error",
        title: gt`Could not import the theme`,
        description: problemText({ code: "too-large" }),
      });
      return;
    }
    setImporting(true);
    try {
      const result = await importThemeXml(await file.text());
      if (!result.ok) {
        toastManager.add({
          type: "error",
          title: gt`Could not import the theme`,
          description: problemText(result.problem),
        });
      } else {
        applyTheme(result.theme.id, key);
        toastManager.add({
          type: "success",
          title: result.replaced ? gt`Theme updated` : gt`Theme installed`,
          description: localized(result.theme.name, locale),
        });
      }
    } catch {
      toastManager.add({
        type: "error",
        title: gt`Could not import the theme`,
        description: gt`The file could not be read.`,
      });
    }
    setImporting(false);
  };

  return (
    <SettingsPageBody
      title={gt({ context: "PAC settings: themes for icons and Agent looks" })`Themes`}
      tag={<ScopeTag scope="client" computer={computer} />}
      description={gt`Customize the logo, icons, Agents, widgets and colors across PAC. Your wallpaper and layout stay the same.`}
      actions={
        <PillButton
          disabled={create.disabled}
          onClick={() => create.open(`${themeCommand(label)} ${prompt}`)}
        >
          <PaletteIcon aria-hidden />
          {label}
        </PillButton>
      }
    >
      <input
        ref={fileInput}
        type="file"
        accept=".xml,application/xml,text/xml"
        className="hidden"
        aria-label={gt`Import theme`}
        onChange={(event) => {
          void importFile(event.target.files?.[0]);
          event.target.value = "";
        }}
      />
      <div
        data-pac-theme-store=""
        className="flex flex-col gap-8"
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes("Files")) event.preventDefault();
        }}
        onDrop={(event) => {
          event.preventDefault();
          void importFile(event.dataTransfer.files[0]);
        }}
      >
        <SettingsBlock
          className="gap-4"
          title={gt({ context: "themes that ship with PAC" })`Featured`}
        >
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,260px),1fr))] gap-4">
            <FeaturedCard
              themeId="pac-default"
              active={activeId === null}
              onApply={() => clearTheme(key)}
              title={gt({ context: "PAC's own look, no theme" })`PAC default`}
              description={gt`PAC’s original logo, icons, widgets and Agent avatars.`}
            />
            <FeaturedCard
              themeId={THEME_3D_ID}
              active={activeId === THEME_3D_ID}
              onApply={() => applyTheme(THEME_3D_ID, key)}
              title={gt`Skeuomorphic 3D`}
              description={gt`A sculpted logo, dimensional icons, ceramic widgets and animated 3D Agents.`}
            />
          </div>
        </SettingsBlock>

        <SettingsBlock
          className="gap-4"
          action={
            <PillButton
              tone="ghost"
              onClick={() => download(themeFileName("my-theme"), exampleXml)}
            >
              <DownloadIcon aria-hidden />
              {gt`Example file`}
            </PillButton>
          }
          title={gt({ context: "themes the user imported from XML files" })`Imported`}
        >
          {!ready ? (
            <Loader2Icon aria-hidden size={16} className="animate-spin text-muted-foreground" />
          ) : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,260px),1fr))] gap-4">
              {themes.map((entry) => (
                <ThemeCard
                  key={entry.theme.id}
                  installed={entry}
                  active={activeId === entry.theme.id}
                  onApply={() => applyTheme(entry.theme.id, key)}
                  onRemove={() =>
                    void removeTheme(entry.theme.id, key).catch(() => {
                      toastManager.add({ type: "error", title: gt`Could not delete` });
                    })
                  }
                />
              ))}
              <button
                type="button"
                disabled={importing}
                onClick={() => fileInput.current?.click()}
                className="flex min-h-48 flex-col items-center justify-center gap-2 rounded-pac-card border border-dashed border-foreground/20 p-4 text-center text-sm font-semibold text-foreground outline-none hover:border-foreground/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-60"
              >
                <FileUpIcon aria-hidden size={18} />
                {gt`Import a theme file`}
                <span className="text-xs font-normal text-muted-foreground">
                  {gt`Choose or drop an .xml file`}
                </span>
              </button>
            </div>
          )}
        </SettingsBlock>
      </div>
    </SettingsPageBody>
  );
}

function CardShell(props: {
  readonly active: boolean;
  readonly preview: ReactNode;
  readonly title: string;
  readonly meta: string | null;
  readonly description: string | null;
  readonly contents?: ReactNode;
  readonly actions: ReactNode;
  readonly themeId: string;
}) {
  return (
    <article
      data-pac-theme-card={props.themeId}
      data-active={props.active ? "" : undefined}
      className={cn(
        "flex min-w-0 flex-col overflow-hidden rounded-pac-card border bg-pac-card",
        props.active ? "border-pac-action" : "border-foreground/10",
      )}
    >
      <div aria-hidden className="relative w-full overflow-hidden bg-foreground/5 text-foreground">
        {props.preview}
      </div>
      <div className="flex flex-1 flex-col gap-2 p-4">
        <div className="flex min-w-0 items-baseline justify-between gap-2">
          <h3 className="truncate text-base font-semibold leading-6 text-foreground">
            {props.title}
          </h3>
          {props.meta ? (
            <span className="shrink-0 truncate text-xs text-muted-foreground">{props.meta}</span>
          ) : null}
        </div>
        {props.description ? (
          <p className="line-clamp-2 text-sm leading-5 text-muted-foreground">
            {props.description}
          </p>
        ) : null}
        {props.contents ? <div className="flex flex-wrap gap-1.5">{props.contents}</div> : null}
        <div className="mt-auto flex flex-wrap items-center gap-2 pt-2">{props.actions}</div>
      </div>
    </article>
  );
}

function Chip(props: { readonly children: ReactNode }) {
  return (
    <span className="rounded-full bg-foreground/6 px-2 py-0.5 text-xs leading-4 text-muted-foreground">
      {props.children}
    </span>
  );
}

function ApplyButton(props: { readonly active: boolean; readonly onApply: () => void }) {
  const gt = useGT();
  return props.active ? (
    <span className="inline-flex min-h-9 items-center gap-1.5 rounded-full bg-pac-action px-4 text-sm font-semibold text-pac-ink">
      <CheckIcon aria-hidden size={14} />
      {gt({ context: "the theme that is applied" })`In use`}
    </span>
  ) : (
    <PillButton onClick={props.onApply}>{gt({ context: "use this theme" })`Apply`}</PillButton>
  );
}

function FeaturedCard(props: {
  readonly themeId: string;
  readonly active: boolean;
  readonly title: string;
  readonly description: string;
  readonly onApply: () => void;
}) {
  return (
    <CardShell
      themeId={props.themeId}
      active={props.active}
      preview={<ThemePreview threeD={props.themeId === THEME_3D_ID} />}
      title={props.title}
      meta="PAC"
      description={props.description}
      actions={<ApplyButton active={props.active} onApply={props.onApply} />}
    />
  );
}

function ThemeCard(props: {
  readonly installed: InstalledTheme;
  readonly active: boolean;
  readonly onApply: () => void;
  readonly onRemove: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const { theme, xml } = props.installed;
  const contents = themeContents(theme);
  return (
    <CardShell
      themeId={theme.id}
      active={props.active}
      preview={<ThemePreview theme={theme} threeD={theme.base === THEME_3D_ID} />}
      title={localized(theme.name, locale)}
      meta={[theme.author, `v${theme.version}`].filter(Boolean).join(" · ")}
      description={theme.description ? localized(theme.description, locale) : null}
      contents={
        <>
          {contents.railIcons > 0 ? (
            <Chip>{gt`${{ count: contents.railIcons }} sidebar icons`}</Chip>
          ) : null}
          {contents.appIcons > 0 ? (
            <Chip>{gt`${{ count: contents.appIcons }} desktop icons`}</Chip>
          ) : null}
          {contents.agents > 0 ? (
            <Chip>{gt`${{ count: contents.agents }} Agent looks`}</Chip>
          ) : null}
        </>
      }
      actions={
        <>
          <ApplyButton active={props.active} onApply={props.onApply} />
          <PillButton
            tone="ghost"
            className="px-2"
            aria-label={gt`Export ${{ name: localized(theme.name, locale) }}`}
            onClick={() => download(themeFileName(theme.id), xml)}
          >
            <DownloadIcon aria-hidden />
            {gt({ context: "save the theme as an XML file" })`Export`}
          </PillButton>
          <PillButton
            tone="ghost"
            className="ml-auto size-9 px-0"
            aria-label={gt`Delete ${{ name: localized(theme.name, locale) }}`}
            onClick={props.onRemove}
          >
            <Trash2Icon aria-hidden />
          </PillButton>
        </>
      }
    />
  );
}

function ThemePreview({
  theme = null,
  threeD,
}: {
  readonly theme?: PacTheme | null;
  readonly threeD: boolean;
}) {
  const spaceEnabled = usePacSpaceEnabled();
  if (theme?.preview)
    return <img src={theme.preview} alt="" className="h-52 w-full object-cover" />;
  const logo = themeIconFor(theme, "logo");
  const avatars = threeD
    ? ["cast:coral", "cast:lavender", "cast:ivory"]
    : ["portrait:coder:0", "portrait:butler:0", "portrait:designer:0"];
  const ceramic = theme?.widgetStyle ? theme.widgetStyle === "ceramic" : threeD;
  return (
    <div className="flex h-52 items-center gap-2 px-3" data-pac-ceramic={ceramic ? "" : undefined}>
      <div className="flex h-44 w-10 shrink-0 flex-col items-center justify-evenly rounded-pac-card bg-pac-card">
        {PREVIEW_RAIL.map(([slot, Icon]) => {
          if (slot === "space" && !spaceEnabled) return null;
          const icon = themeIconFor(theme, `rail.${slot}`);
          return icon ? (
            <ThemeIconImage key={slot} icon={icon} size={20} />
          ) : threeD ? (
            <SkeuoRailIcon key={slot} slot={slot} size={20} />
          ) : (
            <Icon key={slot} size={19} />
          );
        })}
      </div>
      <div className="flex min-w-0 flex-1 flex-col items-center gap-5">
        {logo ? (
          <span className="flex h-8 w-20 items-center justify-center overflow-hidden">
            <ThemeIconImage icon={logo} size={80} className="max-h-8" />
          </span>
        ) : (
          <ThemeLogo threeD={threeD} className="h-8 w-20" />
        )}
        <div className="flex w-full max-w-56 justify-evenly">
          {FEATURED_APPS.map((kind) => {
            const icon = themeIconFor(theme, `app.pac.${kind}`);
            return icon ? (
              <ThemeIconImage key={kind} icon={icon} size={38} />
            ) : (
              <DesktopGlyph
                key={kind}
                kind={kind}
                appId={`pac.${kind}`}
                artworkSize={38}
                previewTheme={threeD ? "3d" : "default"}
              />
            );
          })}
        </div>
        <div className="flex items-center gap-3">
          <div
            data-pac-widget-sample=""
            className="flex h-11 w-16 flex-col items-center justify-center gap-1 rounded-xl border border-foreground/10 bg-pac-card"
          >
            <span data-pac-clock-time="" className="text-base leading-5 font-semibold tabular-nums">
              10:08
            </span>
            <span
              data-pac-meter-track=""
              className="h-1 w-10 overflow-hidden rounded-full bg-foreground/10"
            >
              <div
                className="h-full w-2/3 rounded-full bg-foreground"
                style={{
                  backgroundColor:
                    accentColor(theme?.accent ?? (threeD ? "purple" : "mono")) ?? undefined,
                }}
              />
            </span>
          </div>
          <div className="flex items-center -space-x-1">
            {avatars.map((avatar, index) => {
              const agent = theme?.agents[index];
              const image = agent?.states?.idle ?? agent?.src;
              return image ? (
                <img key={avatar} alt="" src={image} className="size-10 object-contain" />
              ) : (
                <BotAvatar
                  key={avatar}
                  bot={{
                    botId: avatar,
                    name: "",
                    avatar: agent?.cast ? `cast:${agent.cast}` : avatar,
                  }}
                  size={40}
                  skin={false}
                  motion={false}
                  interactive={false}
                />
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
