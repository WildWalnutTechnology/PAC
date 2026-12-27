import { pacPagePath } from "../pages.logic";

declare module "@tanstack/react-router" {
  interface HistoryState {
    pacPhoneBot?: {
      environmentId: string;
      path: string;
      name?: string | undefined;
      fromTasks: boolean;
    };
  }
}

/** Only carry the display name and the return destination, never a conversation preview. */
export function phoneBotLink(
  environmentId: string | undefined,
  path: string,
  name?: string,
  fromTasks = false,
) {
  return {
    to: pacPagePath("bots", path),
    state: environmentId ? { pacPhoneBot: { environmentId, path, name, fromTasks } } : {},
  };
}
