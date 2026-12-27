/**
 * The worktree path the composer line shows after "工作树": from the hidden data folder that holds
 * it (".t3/worktrees/pac/gpu-cost"), else its last two folders. The full path stays in the tooltip.
 */
export function pacWorktreeDisplayPath(path: string): string {
  const parts = path
    .replaceAll("\\", "/")
    .split("/")
    .filter((part) => part.length > 0);
  const hidden = parts.findLastIndex(
    (part, index) => part.startsWith(".") && index < parts.length - 1,
  );
  const from = hidden >= 0 ? hidden : Math.max(0, parts.length - 2);
  return parts.slice(from).join("/");
}
