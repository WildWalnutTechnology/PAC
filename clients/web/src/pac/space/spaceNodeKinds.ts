import { useGT } from "gt-react";
import {
  BotIcon,
  CircleDotIcon,
  FileIcon,
  FolderIcon,
  GitCommitHorizontalIcon,
  MessagesSquareIcon,
  MonitorIcon,
  UsersIcon,
  type LucideIcon,
} from "lucide-react";
import type { SpaceNodeKind } from "./spaceOverview.types";

export function useSpaceNodeKinds(): Record<SpaceNodeKind, { label: string; icon: LucideIcon }> {
  const gt = useGT();
  return {
    project: { label: gt`Project`, icon: FolderIcon },
    session: { label: gt`Threads`, icon: MessagesSquareIcon },
    bot: { label: gt`Bots`, icon: BotIcon },
    computer: { label: gt`Computers`, icon: MonitorIcon },
    file: { label: gt`Files`, icon: FileIcon },
    member: { label: gt`Members`, icon: UsersIcon },
    issue: { label: gt`Issues`, icon: CircleDotIcon },
    commit: { label: gt`Change history`, icon: GitCommitHorizontalIcon },
  };
}
