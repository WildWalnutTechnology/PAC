import { commandProgramName } from "@t3tools/client-runtime/work-log/command-label";

/** The Agent reaches a linked device over ssh, so an ssh command is the Agent using that remote computer. */
export function isRemoteComputerCommand(command: string | undefined): boolean {
  const trimmed = command?.trim();
  return trimmed ? commandProgramName(trimmed) === "ssh" : false;
}
