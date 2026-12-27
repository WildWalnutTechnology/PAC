import { useAtomValue } from "@effect/atom-react";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts";
import { desktopChatThreadId, type DesktopSpace } from "@t3tools/pac-contracts";
import { Atom } from "effect/reactivity";
import { environmentThreadShells } from "~/state/threads";
import { spaceTaskStatus } from "./desktop.logic";

const noThreads = Atom.make(null);

export function useSpaceTasks(environmentId: EnvironmentId | null) {
  const threads = useAtomValue(
    environmentId ? environmentThreadShells.environmentThreadIndexAtom(environmentId) : noThreads,
  );
  return (space: DesktopSpace) => {
    // A later turn can fail without changing the outcome of an earlier task.
    if (!space.agent && space.taskResult) return space.taskResult;
    const id = desktopChatThreadId(space);
    const thread = id ? threads?.get(ThreadId.make(id)) : undefined;
    return spaceTaskStatus(space.agent?.status, thread?.status, thread?.pendingRuntimeRequest);
  };
}
