import { usePacStartNewSession } from "../workspace/useStartNewSession";

/** Keep the text in a draft until the owner confirms the agent, model and permissions. */
export function useStartWebChat() {
  const { start } = usePacStartNewSession();
  return async (prompt: string): Promise<void> => {
    if (!(await start({ prompt }))) throw new Error("Could not open a chat on this computer.");
  };
}
