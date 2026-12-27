import type { DesktopBridge } from "@t3tools/contracts";

type FolderBridge = {
  pac?: Pick<NonNullable<DesktopBridge["pac"]>, "pickLocalFolder"> | undefined;
  pickFolder?: DesktopBridge["pickFolder"] | undefined;
};

/** The selected filesystem owns the path, even when a cloud Agent runs the session. */
export function resolveNativeLocalFolderPicker(
  kind: "device" | "computer",
  isLocal: boolean,
  bridge: FolderBridge | undefined,
): ((initialPath?: string | null) => Promise<string | null>) | null {
  if (!isLocal) return null;
  const pacPicker = bridge?.pac?.pickLocalFolder;
  if (pacPicker) return (initialPath) => pacPicker(initialPath ?? null);
  const legacy = bridge?.pickFolder;
  if (kind === "computer" && legacy) {
    return (initialPath) => legacy(initialPath ? { initialPath } : undefined);
  }
  return null;
}
