import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { PacComputerLinkState } from "@t3tools/pac-contracts";
import { isBotThread } from "../bots/botProjects.logic";
import { usePacComputer } from "../usePacApi";
import { isThemeWorkProject } from "./themeWork.logic";

export function useThemeWork(input: {
  readonly enabled: boolean;
  readonly project: EnvironmentProject | null;
  readonly thread:
    | {
        readonly environmentId: string;
        readonly source: Pick<
          EnvironmentThreadShell["source"],
          "tags" | "createdBy" | "linkOrigin"
        >;
      }
    | undefined;
  readonly link: PacComputerLinkState | null | undefined;
  readonly scratchRoot: string | null | undefined;
}) {
  const { computer } = usePacComputer();
  return (
    input.enabled &&
    computer?.status === "online" &&
    input.thread !== undefined &&
    input.thread.environmentId === computer.environmentId &&
    input.thread.source.createdBy === "user" &&
    !input.thread.source.linkOrigin &&
    !isBotThread(input.thread) &&
    isThemeWorkProject(input.project, computer.environmentId, input.scratchRoot, input.link)
  );
}
