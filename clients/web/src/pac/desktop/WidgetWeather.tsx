import { useGT } from "gt-react";
import {
  Cloud,
  CloudDrizzle,
  CloudFog,
  CloudLightning,
  CloudRain,
  CloudRainWind,
  CloudSnow,
  CloudSun,
  Sun,
} from "lucide-react";
import { cn } from "~/lib/utils";
import type { WeatherKind } from "./widgets.logic";

export const WEATHER_REFRESH_MS = 30 * 60_000;
export const AGENDA_REFRESH_MS = 5 * 60_000;

export function useWeatherWord() {
  const gt = useGT();
  return (kind: WeatherKind): string => {
    switch (kind) {
      case "clear":
        return gt({ context: "weather" })`Clear`;
      case "partly-cloudy":
        return gt({ context: "weather" })`Partly cloudy`;
      case "cloudy":
        return gt({ context: "weather" })`Cloudy`;
      case "fog":
        return gt({ context: "weather" })`Fog`;
      case "drizzle":
        return gt({ context: "weather" })`Drizzle`;
      case "rain":
        return gt({ context: "weather" })`Rain`;
      case "showers":
        return gt({ context: "weather" })`Showers`;
      case "snow":
        return gt({ context: "weather" })`Snow`;
      case "thunderstorm":
        return gt({ context: "weather" })`Thunderstorm`;
    }
  };
}

const weatherIcons = {
  clear: Sun,
  "partly-cloudy": CloudSun,
  cloudy: Cloud,
  fog: CloudFog,
  drizzle: CloudDrizzle,
  rain: CloudRain,
  snow: CloudSnow,
  showers: CloudRainWind,
  thunderstorm: CloudLightning,
} satisfies Record<WeatherKind, typeof Sun>;

export function WeatherGlyph({ kind }: { kind: WeatherKind }) {
  const Icon = weatherIcons[kind];
  return (
    <Icon
      aria-hidden
      size={16}
      className={cn("shrink-0", kind === "clear" ? "text-pac-warn" : "text-pac-focus")}
    />
  );
}
