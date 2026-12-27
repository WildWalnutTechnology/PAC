import type { ScopedThreadRef } from "@t3tools/contracts";
import {
  botComputerDesktopId,
  DEFAULT_COMPUTER_DESKTOP_ID,
  type ComputerStatus,
} from "@t3tools/pac-contracts";
import { readThreadShell } from "~/state/entities";
import { BOT_THREAD_TAG_PREFIX } from "../bots/botProjects.logic";

/** Older ACO versions ignore the thread query. Their bot threads carry an owner tag. */
export function computerDesktopForThread(status: ComputerStatus, ref: ScopedThreadRef): string {
  if (status.threadId === ref.threadId && status.desktopId) return status.desktopId;
  const tag = readThreadShell(ref)?.source.tags?.find((value) =>
    value.startsWith(BOT_THREAD_TAG_PREFIX),
  );
  const botId = tag?.slice(BOT_THREAD_TAG_PREFIX.length);
  return botId ? botComputerDesktopId(botId) : DEFAULT_COMPUTER_DESKTOP_ID;
}
