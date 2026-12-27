import { type CSSProperties, useState } from "react";

import { useMediaQuery } from "~/hooks/useMediaQuery";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { LiveWallpaper, type WallpaperSurface } from "./LiveWallpaper";
import "./wallpaper.css";

import {
  BUILTIN_WALLPAPERS,
  fitStyle,
  liveWallpaperColor,
  wallpaperKey,
  wallpaperTone,
  type DesktopAppearance,
  type WallpaperChoice,
  type WallpaperTone,
} from "./appearance.logic";
import { useWallpaperImage } from "./appearanceStore";
import orbit from "./wallpaper-orbit.webp";
import starry from "../../../../../shared/pac-artwork/starry.jpg";
import dayOcean from "./ocean-day.webp";
import nightOcean from "./ocean-night.webp";
import dayClouds from "./cloudscape-day.webp";
import nightClouds from "./cloudscape-night.webp";
import dayRings from "./rings-day.webp";
import nightRings from "./rings-night.webp";
import dayFerro from "./ferro-day.webp";
import nightFerro from "./ferro-night.webp";
import dayFluid from "./fluid-day.webp";
import nightFluid from "./fluid-night.webp";

const livePosters = {
  tide: { light: dayClouds, dark: nightClouds, position: "69% 28%" },
  embers: { light: dayOcean, dark: nightOcean, position: "73% 52%" },
  cosmos: { light: starry, dark: starry, position: "center" },
  rings: { light: dayRings, dark: nightRings, position: "center" },
  ferro: { light: dayFerro, dark: nightFerro, position: "center" },
  fluid: { light: dayFluid, dark: nightFluid, position: "center" },
};

function wallpaperCss(
  choice: WallpaperChoice,
  fit: DesktopAppearance["fit"],
  image: string | null,
  mode: WallpaperTone,
): CSSProperties {
  switch (choice.kind) {
    case "builtin": {
      if (choice.id === "starry")
        return {
          backgroundImage: `url(${starry})`,
          backgroundSize: "cover",
          backgroundPosition: "left",
        };
      const builtin = BUILTIN_WALLPAPERS.find((entry) => entry.id === choice.id);
      return {
        backgroundImage: choice.id === "orbit" ? `url(${orbit})` : (builtin?.image ?? undefined),
        backgroundSize: "cover",
        backgroundPosition: "center",
      };
    }
    case "live": {
      // The first frame doubles as a thumbnail and the reduced-motion fallback.
      const poster = livePosters[choice.id];
      return {
        backgroundColor: liveWallpaperColor(choice.id, mode),
        backgroundImage:
          choice.id === "cosmos" && mode === "light"
            ? `linear-gradient(#ecf1fbb3, #c8d8f5b3), url(${starry})`
            : `url(${poster[mode]})`,
        backgroundSize: "cover",
        backgroundPosition: poster.position,
      };
    }
    case "color":
      return { backgroundColor: choice.color };
    case "upload":
      return image === null
        ? {}
        : { backgroundImage: `url(${image})`, backgroundColor: "#000", ...fitStyle(fit) };
  }
}

export function useDesktopWallpaperTone(appearance: DesktopAppearance) {
  const mode = useRenderedAppearance();
  return wallpaperTone(appearance, mode);
}

type WallpaperProps = {
  readonly computerKey?: string | undefined;
  readonly appearance: DesktopAppearance;
  readonly surface?: WallpaperSurface;
  readonly suspended?: boolean | undefined;
};

export function DesktopWallpaper(props: WallpaperProps) {
  return (
    <span aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
      {!props.surface || props.surface === "still" ? (
        <Layer {...props} />
      ) : (
        <Transition {...props} />
      )}
    </span>
  );
}

function Transition(props: WallpaperProps) {
  const { appearance, surface } = props;
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const key = wallpaperKey(appearance.wallpaper);
  const [current, setCurrent] = useState(appearance.wallpaper);
  const [previous, setPrevious] = useState<DesktopAppearance | null>(null);
  if (key !== wallpaperKey(current)) {
    setCurrent(appearance.wallpaper);
    setPrevious(reduced ? null : { ...appearance, wallpaper: current });
  } else if (reduced && previous) {
    setPrevious(null);
  }

  return (
    <>
      <Layer key={key} {...props} />
      {previous && !reduced && (
        <Layer
          key={wallpaperKey(previous.wallpaper)}
          appearance={previous}
          surface={surface ?? "still"}
          suspended
          onExit={() => setPrevious(null)}
        />
      )}
    </>
  );
}

function Layer({
  computerKey,
  appearance,
  surface = "still",
  suspended,
  onExit,
}: WallpaperProps & {
  readonly onExit?: () => void;
}) {
  const { wallpaper } = appearance;
  const mode = useRenderedAppearance();
  const image = useWallpaperImage(wallpaper.kind === "upload" ? wallpaper.id : null);
  return (
    <span
      className="absolute inset-0"
      data-pac-wallpaper-exit={onExit ? "" : undefined}
      onAnimationEnd={onExit}
    >
      <span
        data-pac-wallpaper={onExit ? undefined : wallpaper.kind}
        className="absolute inset-0"
        style={wallpaperCss(wallpaper, appearance.fit, image, mode)}
      >
        {wallpaper.kind === "live" && surface !== "still" && (
          <LiveWallpaper
            key={wallpaper.id}
            id={wallpaper.id}
            computerKey={computerKey}
            night={mode === "dark"}
            appearance={appearance}
            surface={surface}
            suspended={suspended}
          />
        )}
      </span>
      {appearance.dim > 0 ? (
        <span className="absolute inset-0 bg-black" style={{ opacity: appearance.dim / 100 }} />
      ) : null}
    </span>
  );
}
