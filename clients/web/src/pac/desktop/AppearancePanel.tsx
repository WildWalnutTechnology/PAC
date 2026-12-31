import { useGT } from "gt-react";
import { useNavigate } from "@tanstack/react-router";
import {
  CheckIcon,
  HeartIcon,
  PauseIcon,
  PlayIcon,
  SkipForwardIcon,
  Undo2Icon,
  ImagePlusIcon,
  Loader2Icon,
  PaletteIcon,
  PipetteIcon,
  XIcon,
} from "lucide-react";
import { type CSSProperties, type ReactNode, useEffect, useId, useRef, useState } from "react";

import { pacPagePath } from "../pages.logic";
import { CollapsibleSettingsBlock, PillButton, Segmented } from "../settings/ui";
import "./appearanceControls.css";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { Switch } from "~/components/ui/switch";
import { toastManager } from "~/components/ui/toast";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { cn } from "~/lib/utils";

import {
  ACCENTS,
  BUILTIN_WALLPAPERS,
  DESKTOP_GRID_STEPS,
  ICON_SIZES,
  LIVE_WALLPAPERS,
  isMusicWallpaper,
  LIVE_SPEEDS,
  ROTATION_MINUTES,
  sameChoice,
  toggleFavorite,
  nextFavorite,
  wallpaperKey,
  type LiveWallpaperId,
  MAX_DIM,
  SOLID_COLORS,
  WALLPAPER_FITS,
  type AccentId,
  type BuiltinWallpaperId,
  type DesktopAppearance,
  type IconSize,
  type WallpaperChoice,
  type WallpaperFit,
} from "./appearance.logic";
import {
  addDesktopWidget,
  deleteWallpaper,
  hideDesktopWidget,
  restoreAppearanceDefaults,
  updateAppearance,
  uploadWallpaper,
  useWallpaperImage,
  type WallpaperUploadFailure,
} from "./appearanceStore";
import { setWallpaperMusic, useWallpaperMusic } from "./wallpaperMusic";
import { useDesktopTheme } from "./useDesktopTheme";
import { DesktopSearchPreview, useWidgetLabels, widgetTitle } from "./DesktopHomeControls";
import { DesktopWallpaper, useDesktopWallpaperTone } from "./DesktopWallpaper";

function useLabels() {
  const gt = useGT();
  const builtin: Record<BuiltinWallpaperId, string> = {
    starry: gt({ context: "wallpaper name" })`Starry night`,
    orbit: gt({ context: "wallpaper name" })`Orbital rings`,
    perihelion: gt({ context: "wallpaper name" })`Perihelion`,
    lightspeed: gt({ context: "wallpaper name" })`Lightspeed`,
    drift: gt({ context: "wallpaper name" })`Star drift`,
    parallax: gt({ context: "wallpaper name" })`Parallax`,
    eclipse: gt({ context: "wallpaper name" })`Eclipse`,
    binary: gt({ context: "wallpaper name" })`Binary stars`,
    comet: gt({ context: "wallpaper name" })`Comet`,
    vortex: gt({ context: "wallpaper name" })`Vortex`,
    dawn: gt({ context: "wallpaper name" })`Dawn`,
    lagoon: gt({ context: "wallpaper name" })`Lagoon`,
    forest: gt({ context: "wallpaper name" })`Forest`,
    dune: gt({ context: "wallpaper name" })`Dune`,
    aurora: gt({ context: "wallpaper name" })`Aurora`,
    graphite: gt({ context: "wallpaper name" })`Graphite`,
    mist: gt({ context: "wallpaper name" })`Mist`,
    amber: gt({ context: "wallpaper name" })`Amber grove`,
    arctic: gt({ context: "wallpaper name" })`Arctic fox`,
    bamboo: gt({ context: "wallpaper name" })`Bamboo grove`,
    beacon: gt({ context: "wallpaper name" })`Beacon`,
    borealis: gt({ context: "wallpaper name" })`Borealis`,
    canal: gt({ context: "wallpaper name" })`Canal town`,
    cassini: gt({ context: "wallpaper name" })`Cassini`,
    cyclone: gt({ context: "wallpaper name" })`Cyclone`,
    delta: gt({ context: "wallpaper name" })`River delta`,
    earthrise: gt({ context: "wallpaper name" })`Earthrise`,
    helix: gt({ context: "wallpaper name" })`Helix`,
    highlands: gt({ context: "wallpaper name" })`Highlands`,
    horizon: gt({ context: "wallpaper name" })`Event horizon`,
    infinity: gt({ context: "wallpaper name" })`Infinity`,
    jade: gt({ context: "wallpaper name" })`Jade`,
    karst: gt({ context: "wallpaper name" })`Karst`,
    meadow: gt({ context: "wallpaper name" })`Meadow`,
    medusa: gt({ context: "wallpaper name" })`Medusa`,
    moonlit: gt({ context: "wallpaper name" })`Moonlit coast`,
    nebula: gt({ context: "wallpaper name" })`Nebula`,
    nightline: gt({ context: "wallpaper name" })`Nightline`,
    opal: gt({ context: "wallpaper name" })`Opal`,
    portico: gt({ context: "wallpaper name" })`Portico`,
    prism: gt({ context: "wallpaper name" })`Prism`,
    redwoods: gt({ context: "wallpaper name" })`Redwoods`,
    resonance: gt({ context: "wallpaper name" })`Resonance`,
    satin: gt({ context: "wallpaper name" })`Satin`,
    saturn: gt({ context: "wallpaper name" })`Saturn`,
    singularity: gt({ context: "wallpaper name" })`Singularity`,
    slipstream: gt({ context: "wallpaper name" })`Slipstream`,
    snowfall: gt({ context: "wallpaper name" })`Snowfall`,
    solstice: gt({ context: "wallpaper name" })`Solstice`,
    sossusvlei: gt({ context: "wallpaper name" })`Sossusvlei`,
    stardust: gt({ context: "wallpaper name" })`Meteor night`,
    summit: gt({ context: "wallpaper name" })`Summit`,
    terraces: gt({ context: "wallpaper name" })`Terraces`,
    titan: gt({ context: "wallpaper name" })`Titan`,
    totality: gt({ context: "wallpaper name" })`Totality`,
    undertow: gt({ context: "wallpaper name" })`Undertow`,
    yakushima: gt({ context: "wallpaper name" })`Yakushima`,
  };
  const fit: Record<WallpaperFit, string> = {
    fill: gt({ context: "wallpaper fit: cover the screen" })`Fill`,
    fit: gt({ context: "wallpaper fit: whole picture visible" })`Fit`,
    stretch: gt({ context: "wallpaper fit" })`Stretch`,
    center: gt({ context: "wallpaper fit" })`Center`,
    tile: gt({ context: "wallpaper fit" })`Tile`,
  };
  const accent: Record<AccentId, string> = {
    mono: gt({ context: "accent colour" })`Monochrome`,
    blue: gt({ context: "accent colour" })`Blue`,
    purple: gt({ context: "accent colour" })`Purple`,
    pink: gt({ context: "accent colour" })`Pink`,
    red: gt({ context: "accent colour" })`Red`,
    orange: gt({ context: "accent colour" })`Orange`,
    yellow: gt({ context: "accent colour" })`Yellow`,
    green: gt({ context: "accent colour" })`Green`,
  };
  const iconSize: Record<IconSize, string> = {
    small: gt({ context: "desktop icon size" })`Small`,
    medium: gt({ context: "desktop icon size" })`Medium`,
    large: gt({ context: "desktop icon size" })`Large`,
  };
  const live: Record<LiveWallpaperId, string> = {
    tide: gt`Cloudscape`,
    embers: gt`Ocean`,
    cosmos: gt`Stardust`,
    rings: gt`Star Rings`,
    ferro: gt`Magnetic Wave`,
    fluid: gt`Fluid`,
  };
  function title(choice: WallpaperChoice) {
    switch (choice.kind) {
      case "live":
        return live[choice.id];
      case "builtin":
        return builtin[choice.id];
      case "upload":
        return gt`My picture`;
      case "color":
        return gt`Solid color` + " · " + choice.color;
    }
  }
  const duration = {
    0: gt`Off`,
    5: gt`5 min`,
    15: gt`15 min`,
    30: gt`30 min`,
    60: gt`60 min`,
  };
  return { title, duration, fit, accent, iconSize };
}

/**
 * 桌面设置. The floating panel and 设置 → 外观 → 桌面主题 share the same controls.
 */
export function AppearancePanel(props: {
  readonly computerKey: string;
  readonly computerLabel: string | null;
  readonly appearance: DesktopAppearance;
  readonly onClose?: () => void;
  readonly variant?: "panel" | "inline";
  readonly onHighlightWidget?: (id: string | null) => void;
  readonly onRemoveWidget?: (id: string) => void;
  readonly depth?: number;
}) {
  const tone = useDesktopWallpaperTone(props.appearance);
  const gt = useGT();
  const labels = useLabels();
  const { appearance, computerKey: key } = props;
  const theme = useDesktopTheme(appearance);
  const set = (change: Partial<DesktopAppearance>) =>
    updateAppearance(key, (current) => ({ ...current, ...change }));
  const { wallpaper, favorites } = appearance;
  const [undo, setUndo] = useState<WallpaperChoice | null>(null);
  const pick = (choice: WallpaperChoice) => {
    if (sameChoice(choice, wallpaper)) return;
    setUndo(wallpaper);
    set({ wallpaper: choice });
  };
  const canUndo =
    undo && (undo.kind !== "upload" || appearance.uploads.some((item) => item.id === undo.id));
  const live = wallpaper.kind === "live";
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const favorite = favorites.some((item) => sameChoice(item, wallpaper));
  const thumb = (choice: WallpaperChoice) => (
    <Thumb
      key={wallpaperKey(choice)}
      label={labels.title(choice)}
      selected={sameChoice(wallpaper, choice)}
      appearance={{ ...appearance, wallpaper: choice, dim: 0 }}
      onSelect={() => pick(choice)}
    />
  );
  const [uploading, setUploading] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const inline = props.variant === "inline";
  const onClose = props.onClose ?? null;
  const navigate = useNavigate();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Escape closes the panel
  useEffect(() => {
    if (inline || onClose === null) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [inline, onClose]);

  const upload = (file: File | undefined) => {
    if (!file) return;
    setUploading(true);
    void uploadWallpaper(key, file)
      .then(
        (failure) => failure,
        (): WallpaperUploadFailure => "unreadable",
      )
      .then((reason) => {
        if (reason === null) {
          setUndo(wallpaper);
          return;
        }
        toastManager.add({
          type: "error",
          title: gt`Could not use this picture`,
          description:
            reason === "not-image"
              ? gt`Choose a picture file (JPG, PNG, WebP, GIF…).`
              : reason === "too-large"
                ? gt`The picture is larger than 40 MB.`
                : reason === "storage"
                  ? gt`This device has no room left to keep it.`
                  : gt`The picture could not be read.`,
        });
      })
      .finally(() => setUploading(false));
  };

  const customColor =
    appearance.wallpaper.kind === "color" ? appearance.wallpaper.color : "#1f3b73";
  const customColorSelected =
    appearance.wallpaper.kind === "color" && !SOLID_COLORS.includes(customColor);
  const isUpload = appearance.wallpaper.kind === "upload";

  const body = (
    <div
      className={
        inline
          ? "flex flex-col gap-8"
          : "flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-5 pb-5"
      }
    >
      <CollapsibleSettingsBlock
        {...(inline ? { id: "desktop-widgets" } : {})}
        title={gt`Edit widgets`}
      >
        <div className="flex flex-col gap-3">
          <Row label={gt`Show widgets`}>
            <Switch
              size="pac"
              checked={appearance.showWidgets}
              onCheckedChange={(checked) => set({ showWidgets: checked })}
              aria-label={gt`Show widgets`}
            />
          </Row>
          {appearance.showWidgets && (
            <>
              <WidgetEditor
                computerKey={key}
                appearance={appearance}
                onHighlight={props.onHighlightWidget}
                onRemove={props.onRemoveWidget ?? ((id) => hideDesktopWidget(key, id))}
              />
              <Row label={gt({ context: "widget style" })`Style`}>
                <Segmented
                  label={gt({ context: "widget style" })`Style`}
                  value={theme.widgetStyle}
                  options={[
                    ...(theme.threeD || theme.widgetStyle === "ceramic"
                      ? [{ value: "ceramic" as const, label: gt`Skeuomorphic 3D` }]
                      : []),
                    { value: "solid", label: gt({ context: "widget style" })`Solid` },
                    { value: "glass", label: gt({ context: "widget style" })`Frosted glass` },
                  ]}
                  onChange={(widgetStyle) => {
                    if (theme.threeD) set({ widgetStyle3D: widgetStyle });
                    else set({ widgetStyle });
                  }}
                />
              </Row>
            </>
          )}
        </div>
      </CollapsibleSettingsBlock>

      <section className="flex min-w-0 flex-col gap-3">
        <div
          data-pac-wallpaper-preview=""
          className="relative isolate aspect-video max-h-80 w-full overflow-hidden rounded-pac-card bg-background"
        >
          <DesktopWallpaper appearance={appearance} surface="preview" computerKey={key} />
          {wallpaper.kind === "live" && <DesktopSearchPreview scene={wallpaper.id} tone={tone} />}
          <div className="absolute inset-x-0 bottom-0 flex items-center gap-1 bg-linear-to-t from-black/75 to-transparent px-3 pt-9 pb-3 text-white">
            <strong className="min-w-0 flex-1 truncate pl-1 text-base font-semibold">
              {labels.title(wallpaper)}
            </strong>
            {canUndo && (
              <PreviewButton
                label={gt`Undo wallpaper change`}
                onClick={() => {
                  set({ wallpaper: undo });
                  setUndo(null);
                }}
              >
                <Undo2Icon size={17} />
              </PreviewButton>
            )}
            <PreviewButton
              label={favorite ? gt`Remove from favorites` : gt`Add to favorites`}
              onClick={() => updateAppearance(key, (current) => toggleFavorite(current, wallpaper))}
            >
              <HeartIcon size={17} fill={favorite ? "currentColor" : "none"} />
            </PreviewButton>
            {live && !reduced && (
              <PreviewButton
                label={appearance.livePaused ? gt`Play wallpaper` : gt`Pause wallpaper`}
                onClick={() => set({ livePaused: !appearance.livePaused })}
              >
                {appearance.livePaused ? (
                  <PlayIcon size={16} fill="currentColor" />
                ) : (
                  <PauseIcon size={16} fill="currentColor" />
                )}
              </PreviewButton>
            )}
            {favorites.length > 1 && (
              <PreviewButton
                label={gt`Next wallpaper`}
                onClick={() => pick(nextFavorite(appearance).wallpaper)}
              >
                <SkipForwardIcon size={16} />
              </PreviewButton>
            )}
          </div>
        </div>
        <SubTitle>{gt`Live wallpapers`}</SubTitle>
        <div className="grid grid-cols-3 gap-2">
          {LIVE_WALLPAPERS.map((id) => thumb({ kind: "live", id }))}
        </div>
        {live &&
          (reduced ? (
            <p className="text-sm text-muted-foreground">{gt`Reduced motion is on`}</p>
          ) : (
            <>
              {isMusicWallpaper(wallpaper.id) && (
                <WallpaperMusicControl
                  key={wallpaperKey(wallpaper)}
                  computerKey={key}
                  id={wallpaper.id}
                  remembered={appearance.musicWallpapers.includes(wallpaper.id)}
                  paused={appearance.livePaused}
                />
              )}
              <Row label={gt`Pointer interaction`}>
                <Switch
                  size="pac"
                  aria-label={gt`Pointer interaction`}
                  checked={appearance.liveInteractive}
                  onCheckedChange={(liveInteractive) => set({ liveInteractive })}
                />
              </Row>
              <Row label={gt`Playback speed`}>
                <Segmented
                  label={gt`Playback speed`}
                  value={String(appearance.liveSpeed)}
                  options={LIVE_SPEEDS.map((speed) => ({
                    value: String(speed),
                    label: speed + "×",
                  }))}
                  onChange={(value) =>
                    set({ liveSpeed: LIVE_SPEEDS.find((speed) => String(speed) === value) ?? 1 })
                  }
                />
              </Row>
            </>
          ))}
        <SubTitle>{gt`Still wallpapers`}</SubTitle>
        <div data-pac-wallpaper-gallery="" className="grid grid-cols-3 gap-2">
          {BUILTIN_WALLPAPERS.map((entry) => thumb({ kind: "builtin", id: entry.id }))}
        </div>
        {favorites.length > 0 && (
          <>
            <SubTitle>{gt`Favorite wallpapers`}</SubTitle>
            <div
              role="group"
              aria-label={gt`Favorite wallpapers`}
              className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,96px),1fr))] gap-2"
            >
              {favorites.map(thumb)}
            </div>
            {favorites.length > 1 && (
              <Row label={gt`Rotate favorites`}>
                <select
                  aria-label={gt`Rotate favorites`}
                  className="h-9 max-w-full rounded-lg border border-foreground/12 bg-card px-2 text-sm focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  value={appearance.rotationMinutes}
                  onChange={(event) =>
                    set({
                      rotationMinutes:
                        ROTATION_MINUTES.find(
                          (minutes) => String(minutes) === event.target.value,
                        ) ?? 0,
                    })
                  }
                >
                  {ROTATION_MINUTES.map((minutes) => (
                    <option key={minutes} value={minutes}>
                      {labels.duration[minutes]}
                    </option>
                  ))}
                </select>
              </Row>
            )}
          </>
        )}
        <SubTitle>{gt({ context: "solid wallpaper colours" })`Colors`}</SubTitle>
        <div className="flex flex-wrap items-center gap-1.5">
          {SOLID_COLORS.map((color) => {
            const choice: WallpaperChoice = { kind: "color", color };
            const selected = sameChoice(appearance.wallpaper, choice);
            return (
              <Swatch
                key={color}
                label={color}
                selected={selected}
                style={{ backgroundColor: color }}
                onClick={() => pick(choice)}
              />
            );
          })}
          <label
            style={customColorSelected ? { backgroundColor: customColor } : undefined}
            className="relative flex size-8 pointer-coarse:size-11 focus-within:ring-2 focus-within:ring-inset focus-within:ring-ring cursor-pointer items-center justify-center rounded-full border border-foreground/15 text-muted-foreground hover:text-foreground"
          >
            {customColorSelected ? (
              <span className="grid size-4 place-items-center rounded-full bg-pac-action text-pac-ink">
                <CheckIcon size={12} />
              </span>
            ) : (
              <PipetteIcon size={16} />
            )}
            <input
              type="color"
              aria-label={gt`Custom color`}
              value={customColor}
              className="absolute inset-0 size-full cursor-pointer opacity-0"
              onChange={(event) => pick({ kind: "color", color: event.target.value.toLowerCase() })}
            />
          </label>
        </div>

        <SubTitle>{gt`Your pictures`}</SubTitle>
        <Grid>
          <button
            type="button"
            className="flex aspect-[4/3] flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-foreground/20 text-sm font-semibold leading-5 text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring hover:border-foreground/40 hover:text-foreground disabled:opacity-60"
            disabled={uploading}
            onClick={() => fileInput.current?.click()}
          >
            {uploading ? (
              <Loader2Icon size={16} className="animate-spin" />
            ) : (
              <ImagePlusIcon size={16} />
            )}
            {gt`Add picture`}
          </button>
          {appearance.uploads.map((entry) => (
            <UploadThumb
              key={entry.id}
              id={entry.id}
              selected={
                isUpload && sameChoice(appearance.wallpaper, { kind: "upload", id: entry.id })
              }
              onSelect={() => pick({ kind: "upload", id: entry.id })}
              onDelete={() => deleteWallpaper(key, entry.id)}
            />
          ))}
        </Grid>
        <input
          ref={fileInput}
          type="file"
          accept="image/*"
          className="hidden"
          aria-label={gt`Add picture`}
          onChange={(event) => {
            upload(event.target.files?.[0]);
            event.target.value = "";
          }}
        />
        <p className="text-sm leading-5.5 text-muted-foreground">
          {gt`Or drop a picture on this panel.`}
        </p>

        {isUpload ? (
          <>
            <Row label={gt`Show picture`}>
              <Segmented
                label={gt`Show picture`}
                value={appearance.fit}
                options={WALLPAPER_FITS.map((fit) => ({ value: fit, label: labels.fit[fit] }))}
                onChange={(fit) => set({ fit })}
              />
            </Row>
          </>
        ) : null}

        <Row label={gt`Dim wallpaper`}>
          <div className="flex items-center gap-2">
            <input
              type="range"
              min={0}
              max={MAX_DIM}
              step={5}
              value={appearance.dim}
              aria-label={gt`Dim wallpaper`}
              aria-valuetext={appearance.dim + "%"}
              data-pac-wallpaper-dim=""
              style={{ "--dim-progress": (100 * appearance.dim) / MAX_DIM + "%" } as CSSProperties}
              onChange={(event) => set({ dim: Number(event.target.value) })}
            />
            <span className="w-8 text-right font-mono text-xs text-muted-foreground">
              {appearance.dim}%
            </span>
          </div>
        </Row>
      </section>

      <Section title={gt`Accent color`}>
        <div className="flex flex-wrap items-center gap-2">
          {ACCENTS.map((entry) => {
            const selected = theme.accent === entry.id;
            return (
              <Swatch
                key={entry.id}
                label={labels.accent[entry.id]}
                selected={selected}
                style={
                  entry.color
                    ? { backgroundColor: entry.color }
                    : {
                        background:
                          "linear-gradient(135deg, var(--foreground) 50%, var(--background) 50%)",
                      }
                }
                onClick={() => set(theme.threeD ? { accent3D: entry.id } : { accent: entry.id })}
              />
            );
          })}
        </div>
        <p className="text-sm leading-5.5 text-muted-foreground">
          {labels.accent[theme.accent]} ·{" "}
          {gt`Used for the open tab, meters and highlights on this desktop.`}
        </p>
      </Section>

      <div
        data-pac-theme-store-entry=""
        className="flex flex-wrap items-center justify-between gap-3 rounded-pac-card border border-foreground/10 px-4 py-3"
      >
        <div className="flex min-w-0 items-center gap-3">
          <PaletteIcon aria-hidden size={18} className="shrink-0 text-muted-foreground" />
          <div className="min-w-0">
            <p className="text-sm font-semibold leading-5 text-foreground">{gt`Theme store`}</p>
            <p className="text-xs leading-4 text-muted-foreground">
              {gt`Icons and Agent looks in one theme`}
            </p>
          </div>
        </div>
        <PillButton
          onClick={() => {
            onClose?.();
            void navigate({ to: pacPagePath("settings", "appearance/themes") });
          }}
        >
          {gt({ context: "button: open the theme store" })`Browse themes`}
        </PillButton>
      </div>

      <Section title={gt({ context: "desktop icons" })`Icons`}>
        <Row label={gt({ context: "desktop icon size" })`Size`}>
          <Segmented
            label={gt({ context: "desktop icon size" })`Size`}
            value={appearance.iconSize}
            options={ICON_SIZES.map((size) => ({ value: size, label: labels.iconSize[size] }))}
            onChange={(iconSize) => set({ iconSize })}
          />
        </Row>
        <Row label={gt`Snap grid`}>
          <Segmented
            label={gt`Snap grid`}
            value={String(appearance.gridStep)}
            options={DESKTOP_GRID_STEPS.map((size) => ({
              value: String(size),
              label: gt`${{ size }} px`,
            }))}
            onChange={(step) => {
              const gridStep = DESKTOP_GRID_STEPS.find((size) => String(size) === step);
              if (gridStep) set({ gridStep });
            }}
          />
        </Row>
        <Row label={gt({ context: "desktop icon names" })`Show names`}>
          <Switch
            size="pac"
            checked={appearance.showLabels}
            onCheckedChange={(checked) => set({ showLabels: checked })}
            aria-label={gt({ context: "desktop icon names" })`Show names`}
          />
        </Row>
      </Section>
    </div>
  );

  const restore = (
    <PillButton
      onClick={() => {
        setUndo(null);
        restoreAppearanceDefaults(key);
      }}
    >{gt`Restore defaults`}</PillButton>
  );

  if (inline) {
    return (
      <div
        data-pac-appearance-inline=""
        className="flex w-full min-w-0 flex-col"
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes("Files")) event.preventDefault();
        }}
        onDrop={(event) => {
          event.preventDefault();
          upload(event.dataTransfer.files[0]);
        }}
      >
        {body}
        <div className="flex justify-end pt-4">{restore}</div>
      </div>
    );
  }

  return (
    <aside
      role="dialog"
      aria-labelledby={titleId}
      data-pac-appearance-panel=""
      style={{ zIndex: props.depth }}
      className="absolute top-3 right-3 bottom-3 z-30 flex w-[388px] max-w-[calc(100%-24px)] flex-col overflow-hidden rounded-2xl border border-input bg-popover text-popover-foreground shadow-xl dark:shadow-none"
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("Files")) event.preventDefault();
      }}
      onDrop={(event) => {
        event.preventDefault();
        upload(event.dataTransfer.files[0]);
      }}
    >
      <header className="flex shrink-0 items-start justify-between gap-3 px-5 pt-4 pb-3">
        <div className="min-w-0">
          <h2 id={titleId} className="text-base font-semibold">
            {gt`Desktop Settings`}
          </h2>
          <p className="truncate text-xs text-muted-foreground">
            {props.computerLabel
              ? gt`${{ computer: props.computerLabel }} · saved on this device`
              : gt`Saved on this device`}
          </p>
        </div>
        <button
          type="button"
          aria-label={gt({ context: "button, closes the panel" })`Close`}
          className="flex size-8 pointer-coarse:size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-foreground/8 hover:text-foreground"
          onClick={() => onClose?.()}
        >
          <XIcon size={15} />
        </button>
      </header>

      {body}

      <footer className="flex shrink-0 justify-between gap-2 border-t border-foreground/8 px-5 py-3">
        {restore}
        <button
          type="button"
          className="min-h-9 rounded-full bg-pac-action px-4 text-sm font-semibold text-pac-ink focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          onClick={() => onClose?.()}
        >
          {gt`Done`}
        </button>
      </footer>
    </aside>
  );
}

function revealMusicHelp(node: HTMLDivElement | null) {
  node?.scrollIntoView({ block: "nearest" });
}

function WallpaperMusicControl(props: {
  readonly computerKey: string;
  readonly id: LiveWallpaperId;
  readonly remembered: boolean;
  readonly paused: boolean;
}) {
  const gt = useGT();
  const music = useWallpaperMusic(props.computerKey, props.id);
  const [failed, setFailed] = useState(false);
  const helpId = useId();
  const bridge = window.desktopBridge;
  const mac = bridge?.getClientPlatform?.() === "darwin";
  const showHelp = failed && music === "off" && !props.paused;
  const setEnabled = (enabled: boolean) => {
    setFailed(false);
    void setWallpaperMusic(props.computerKey, props.id, enabled).catch(() => setFailed(true));
  };
  return (
    <Row label={gt`Follow music`}>
      <Switch
        size="pac"
        aria-label={gt`Follow music`}
        aria-describedby={showHelp ? helpId : undefined}
        checked={props.remembered || music === "on"}
        disabled={(props.paused && !props.remembered) || music === "pending"}
        onCheckedChange={setEnabled}
      />
      {props.remembered && music === "off" && !props.paused && (
        <div className="w-full">
          <PillButton onClick={() => setEnabled(true)}>{gt`Reconnect`}</PillButton>
        </div>
      )}
      {showHelp && (
        <div
          id={helpId}
          role="alert"
          className="w-full text-sm leading-5 text-muted-foreground"
          ref={revealMusicHelp}
        >
          <p className="mb-1 font-medium text-foreground">{gt`Could not access system audio`}</p>
          {mac ? (
            <>
              <p>{gt`In System Settings → Privacy & Security → Screen & System Audio Recording, allow PAC. Restart PAC if prompted, then turn on Follow music again.`}</p>
              <button
                type="button"
                className="mt-1 min-h-8 rounded-sm font-medium text-foreground underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                onClick={() =>
                  void bridge.openSystemSettings("screen-recording").catch(() => false)
                }
              >
                {gt`Open System Settings →`}
              </button>
            </>
          ) : !bridge && typeof navigator.mediaDevices?.getDisplayMedia === "function" ? (
            <p>{gt`Turn on Follow music again, choose the tab playing music or the entire screen, and enable audio sharing before you share.`}</p>
          ) : (
            <p>{gt`Check that this device supports system audio sharing, then turn on Follow music again.`}</p>
          )}
        </div>
      )}
    </Row>
  );
}

function PreviewButton(props: {
  readonly label: string;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={props.label}
            onClick={props.onClick}
            className="grid size-9 shrink-0 place-items-center rounded-full bg-black/25 text-white hover:bg-black/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white pointer-coarse:size-11"
          >
            {props.children}
          </button>
        }
      />
      <TooltipPopup>{props.label}</TooltipPopup>
    </Tooltip>
  );
}

function WidgetEditor(props: {
  readonly computerKey: string;
  readonly appearance: DesktopAppearance;
  readonly onHighlight: ((id: string | null) => void) | undefined;
  readonly onRemove: (id: string) => void;
}) {
  const gt = useGT();
  const labels = useWidgetLabels();
  const { onHighlight } = props;
  const addChoices = useRef<HTMLFieldSetElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- collapsing the editor also ends a pointer or keyboard preview.
  useEffect(() => () => onHighlight?.(null), [onHighlight]);
  const { widgetIds, hiddenWidgets } = props.appearance;
  const visible = widgetIds.filter((id) => !hiddenWidgets.includes(id));
  return (
    <div className="flex flex-col gap-3 border-b border-foreground/6 pb-3">
      {visible.length > 0 && (
        <ul className="divide-y divide-foreground/6">
          {visible.map((id, index) => {
            const label = widgetTitle(id, visible, labels);
            return (
              <li
                key={id}
                className="flex min-h-11 items-center justify-between gap-3"
                onPointerEnter={() => onHighlight?.(id)}
                onPointerLeave={() => onHighlight?.(null)}
              >
                <span className="text-sm font-medium text-foreground">{label}</span>
                <PillButton
                  tone="ghost"
                  aria-label={gt`Remove widget` + " · " + label}
                  onFocus={() => onHighlight?.(id)}
                  onBlur={() => onHighlight?.(null)}
                  onClick={(event) => {
                    const buttons = event.currentTarget.closest("ul")?.querySelectorAll("button");
                    const next =
                      buttons?.[index + 1] ??
                      buttons?.[index - 1] ??
                      addChoices.current?.querySelector("button");
                    onHighlight?.(null);
                    props.onRemove(id);
                    next?.focus({ preventScroll: true });
                  }}
                >
                  {gt`Remove`}
                </PillButton>
              </li>
            );
          })}
        </ul>
      )}
      <fieldset ref={addChoices} className="min-w-0">
        <legend className="mb-2 text-sm font-semibold text-foreground">{gt`Add widget`}</legend>
        <div className="flex flex-wrap gap-2">
          {Object.entries(labels).map(([kind, label]) => (
            <PillButton key={kind} onClick={() => addDesktopWidget(props.computerKey, kind)}>
              {label}
            </PillButton>
          ))}
        </div>
      </fieldset>
    </div>
  );
}

function Section(props: { readonly title: string; readonly children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-foreground/6 pb-3">
        <h2 className="text-lg font-semibold leading-6.5 text-foreground">{props.title}</h2>
      </div>
      {props.children}
    </section>
  );
}

function SubTitle(props: { readonly children: ReactNode }) {
  return (
    <h3 className="mt-2 text-base font-semibold leading-6 text-foreground">{props.children}</h3>
  );
}

function Grid(props: { readonly children: ReactNode }) {
  return <div className="grid w-full max-w-[440px] grid-cols-4 gap-2">{props.children}</div>;
}

function Row(props: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-foreground/6 pb-2">
      <span className="text-sm font-semibold leading-5.5 text-foreground">{props.label}</span>
      {props.children}
    </div>
  );
}

function Thumb(props: {
  readonly label: string;
  readonly selected: boolean;
  readonly appearance: DesktopAppearance;
  readonly onSelect: () => void;
}) {
  return (
    <button
      type="button"
      data-pac-wallpaper-thumb=""
      aria-label={props.label}
      aria-pressed={props.selected}
      className="group flex min-w-0 flex-col items-center gap-1 outline-none"
      onClick={props.onSelect}
    >
      <span
        className={cn(
          "relative block aspect-[3/2] w-full overflow-hidden rounded-lg bg-black after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:border after:border-foreground/10 group-focus-visible:after:border-2 group-focus-visible:after:border-pac-focus",
          props.selected && "after:border-2 after:border-pac-action",
        )}
      >
        <DesktopWallpaper appearance={props.appearance} />
        {props.selected && (
          <span className="absolute right-1.5 bottom-1.5 grid size-4 place-items-center rounded-full bg-pac-action text-pac-ink">
            <CheckIcon aria-hidden size={12} strokeWidth={2.5} />
          </span>
        )}
      </span>
      <span className="max-w-full truncate text-center text-xs font-medium leading-4 text-foreground">
        {props.label}
      </span>
    </button>
  );
}

function UploadThumb(props: {
  readonly id: string;
  readonly selected: boolean;
  readonly onSelect: () => void;
  readonly onDelete: () => void;
}) {
  const gt = useGT();
  const image = useWallpaperImage(props.id);
  return (
    <div className="group relative">
      <button
        type="button"
        aria-label={gt`Your picture`}
        aria-pressed={props.selected}
        className={cn(
          "block aspect-[4/3] w-full overflow-hidden rounded-lg border border-foreground/10 bg-muted bg-cover bg-center outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
          props.selected && "ring-2 ring-pac-action ring-offset-2 ring-offset-background",
        )}
        style={image ? { backgroundImage: `url(${image})` } : undefined}
        onClick={props.onSelect}
      />
      <button
        type="button"
        aria-label={gt`Remove picture`}
        className="absolute -top-1.5 -right-1.5 flex size-8 pointer-coarse:size-11 opacity-0 pointer-coarse:opacity-100 items-center justify-center rounded-full border border-foreground/15 bg-popover text-muted-foreground shadow-sm group-hover:opacity-100 group-focus-within:opacity-100 hover:text-foreground"
        onClick={props.onDelete}
      >
        <XIcon size={14} />
      </button>
    </div>
  );
}

function Swatch(props: {
  readonly label: string;
  readonly selected: boolean;
  readonly style: CSSProperties;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={props.label}
      aria-pressed={props.selected}
      onClick={props.onClick}
      style={props.style}
      className="grid size-8 shrink-0 place-items-center rounded-full border border-foreground/20 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring pointer-coarse:size-11"
    >
      {props.selected && (
        <span className="grid size-4 place-items-center rounded-full bg-pac-action text-pac-ink">
          <CheckIcon aria-hidden size={12} strokeWidth={2.5} />
        </span>
      )}
    </button>
  );
}
