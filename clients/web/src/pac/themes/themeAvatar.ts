import { avatarForStyle } from "@pac/mascot";
import { themeAgentFor, type PacTheme } from "./theme.logic";

export { saveAvatarChoice } from "@pac/mascot";

export function themeAvatarFor(
  theme: PacTheme | null,
  threeD: boolean,
  botId: string,
  saved?: string | null,
  seed = botId,
) {
  const avatar = avatarForStyle(threeD ? "3d" : "card", seed, saved);
  const specs = saved?.split("|") ?? [];
  const prefix = `theme:${theme?.id}:`;
  const choice = specs.find((spec) => spec.startsWith(prefix));
  const agent = themeAgentFor(
    theme,
    botId,
    choice ? Number(choice.slice(prefix.length)) : undefined,
  );
  return { avatar, agent };
}
