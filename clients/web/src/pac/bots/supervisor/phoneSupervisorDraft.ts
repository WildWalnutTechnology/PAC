import { ThreadId, type EnvironmentId } from "@t3tools/contracts";
import { createContext } from "react";

export function botDraftRoute(environmentId: EnvironmentId, id: string) {
  return { environmentId, threadId: ThreadId.make("pac-bot:" + id) };
}

// Only the editor for this exact Bot thread may consume the explicit send gesture.
export const PhoneSupervisorSend = createContext<{
  environmentId: EnvironmentId;
  id: string;
  take: () => string | undefined;
} | null>(null);

export function phoneSupervisorSend(environmentId: EnvironmentId, id: string, prompt: string) {
  const expires = performance.now() + 15_000;
  let used = false;
  return {
    environmentId,
    id,
    take() {
      if (used || performance.now() > expires) return;
      used = true;
      return prompt;
    },
  };
}
