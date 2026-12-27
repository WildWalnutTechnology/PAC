import {
  casts,
  portraitHairColor,
  portraits,
  spirits,
  withPortraitHair,
  type BotAvatarSkin,
} from "@pac/mascot";
import { useGT, useMessages } from "gt-react";

import { saveAvatarChoice, themeAvatarFor } from "../themes/themeAvatar";
import { useActiveTheme, useIs3DTheme } from "../themes/themeStore";
import { castNames, portraitLabel, spiritNames } from "./portraitChoices";

export interface AvatarChoice {
  readonly spec: string;
  readonly label: string;
  readonly skin?: BotAvatarSkin;
  readonly company?: boolean;
}

/** Only scroll the grid. Scrolling the dialog too would push the preview out of view. */
export function revealAvatarChoice(cell: HTMLButtonElement | null) {
  const grid = cell?.closest<HTMLElement>("[data-pac-avatar-grid]");
  if (!cell || !grid) return;
  const bounds = grid.getBoundingClientRect();
  const rect = cell.getBoundingClientRect();
  if (rect.top < bounds.top || rect.bottom > bounds.bottom) {
    grid.scrollTop += rect.top - bounds.top - (bounds.height - rect.height) / 2;
  }
}

export function useAvatarChoices(
  seed: string,
  saved?: string,
  defaultStyle?: "cast",
  homeId?: string,
) {
  const gt = useGT();
  const m = useMessages();
  const theme = useActiveTheme();
  const threeD = useIs3DTheme() || (defaultStyle === "cast" && !theme);
  const { avatar, agent } = themeAvatarFor(theme, threeD, seed, saved, homeId);
  const savedPortrait = saved?.split("|").find((spec) => spec.startsWith("portrait:"));
  const hair = portraitHairColor(savedPortrait ?? avatar);
  const pool = theme?.agents.filter((a) => a.bot === null) ?? [];
  // An override for a single state (e.g. done) still lets the user pick the base face.
  const options = agent?.bot ? [agent] : pool;
  const custom = theme && agent && options.some((a) => a.src || a.cast || a.states?.idle);
  const handDrawn = !custom && !threeD;
  const robotChoices: AvatarChoice[] = custom
    ? []
    : casts.map((c) => ({ spec: c.spec, label: m(castNames[c.id]) }));
  const portraitChoices: AvatarChoice[] = custom
    ? []
    : portraits.map((p) => ({
        spec: p.spec,
        label: portraitLabel(m, p),
        company: p.profession.startsWith("org_"),
      }));
  const spiritChoices: AvatarChoice[] = custom
    ? []
    : spirits.map(({ id, spec }) => ({ spec, label: m(spiritNames[id]) }));
  let choices: AvatarChoice[];
  let selected = avatar.split("@", 1)[0]!;
  if (custom) {
    choices = options.map((look, index) => ({
      spec: `theme:${theme.id}:${index}`,
      label: look.name ?? (look.cast ? m(castNames[look.cast]) : gt`Avatar ${index + 1}`),
      skin: { ...look, avatar },
    }));
    selected = choices[options.indexOf(agent)]!.spec;
  } else if (threeD) {
    choices = robotChoices;
  } else {
    choices = portraitChoices;
  }
  const pick = (spec: string) => {
    if (custom && agent.bot) return saved ?? avatar;
    return saveAvatarChoice(
      saved,
      spec.startsWith("portrait:") ? withPortraitHair(spec, hair) : spec,
    );
  };
  return {
    choices,
    robotChoices,
    portraitChoices,
    spiritChoices,
    selected,
    handDrawn,
    hair,
    preview: { ...agent, avatar },
    value: pick(selected),
    pick,
    recolor: (color?: string) => {
      const portrait = selected.startsWith("portrait:")
        ? selected
        : (savedPortrait?.split("@")[0] ?? portraitChoices[0]?.spec ?? choices[0]!.spec);
      return saveAvatarChoice(saved, withPortraitHair(portrait, color));
    },
  };
}
