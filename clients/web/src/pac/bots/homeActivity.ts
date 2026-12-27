export { homeAvatarSpec as avatarOf } from "@pac/mascot";
import type { PacApi } from "../api";

export interface Activity {
  projectId?: string;
  pinned?: boolean;
  private?: boolean;
  outside?: boolean;
  routineRunId?: string;
  quiet?: boolean;
  hidden?: boolean;
  botApi?: boolean;
  unread?: boolean;
  threadId?: string;
  activity?: string;
  busy?: boolean;
  archivedAt?: number;
  title?: string;
  updatedAt?: number;
  createdAt?: number;
  closedBy?: { at: number };
  openedBy?: { helper?: boolean };
  usage?: { turns: number };
  shared?: boolean;
  sharedChat?: boolean;
}
export interface HomeActivity extends Activity {
  id: string;
  mainThreadId?: string;
  name: string;
  projects?: { id: string; name: string }[];
  archived?: boolean;
  color?: string;
  mascotBody?: string;
  mascotMaterial?: string | null;
  mascotBodyColor?: string | null;
  tasks?: Activity[];
}

// No OpenMausBot sidecar is distributed. An empty roster leaves agent tasks visible.
export function createBotActivityHook<T>(project: (bots: readonly HomeActivity[]) => T) {
  const empty = project([]);
  return function useBotActivity(api: PacApi | null) {
    return api ? empty : null;
  };
}
