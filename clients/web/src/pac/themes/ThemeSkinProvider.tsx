import { BotAvatarSkinContext, type BotAvatarSkinResolver } from "@pac/mascot";
import type { ReactNode } from "react";

import { themeAvatarFor } from "./themeAvatar";
import { useActiveTheme, useIs3DTheme } from "./themeStore";
import { ThemeTokenStyles } from "./ThemeTokenStyles";

/** The active theme's Agent looks stand in for every bot's avatar (主题商店). */
export function ThemeSkinProvider(props: { readonly children: ReactNode }) {
  const theme = useActiveTheme();
  const threeD = useIs3DTheme();
  const resolve: BotAvatarSkinResolver = (botId, saved, seed) => {
    const { avatar, agent } = themeAvatarFor(theme, threeD, botId, saved, seed);
    return { ...agent, avatar };
  };
  return (
    <BotAvatarSkinContext value={resolve}>
      <ThemeTokenStyles tokens={theme?.tokens ?? null} />
      {props.children}
    </BotAvatarSkinContext>
  );
}
