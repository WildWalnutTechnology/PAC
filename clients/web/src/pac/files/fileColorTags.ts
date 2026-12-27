import type { useGT } from "gt-react";

export const FILE_COLOR_TAGS = [
  "Red",
  "Orange",
  "Yellow",
  "Blue",
  "Purple",
  "Green",
  "Gray",
] as const;

export function fileTagLabel(name: string, gt: ReturnType<typeof useGT>): string {
  switch (name) {
    case "Red":
      return gt({ context: "file tag color" })`Red`;
    case "Orange":
      return gt({ context: "file tag color" })`Orange`;
    case "Yellow":
      return gt({ context: "file tag color" })`Yellow`;
    case "Blue":
      return gt({ context: "file tag color" })`Blue`;
    case "Purple":
      return gt({ context: "file tag color" })`Purple`;
    case "Green":
      return gt({ context: "file tag color" })`Green`;
    case "Gray":
      return gt({ context: "file tag color" })`Gray`;
    default:
      return name;
  }
}
