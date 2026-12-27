import type { FileEntry } from "@t3tools/pac-contracts";
import type { ReactNode } from "react";

import { useRenderedAppearance } from "~/hooks/useTheme";
import { cn } from "~/lib/utils";

import { FileArtPalette, FileFormatArt } from "./FileFormatArt";
import { useFileThemeArt } from "./FileThemeIcon";
import { formatLabel } from "./fileFormat";
import { fileKind } from "./files.logic";

export function FileGridPalette(props: { readonly count: number; readonly children: ReactNode }) {
  const dark = useRenderedAppearance() === "dark";
  return <FileArtPalette {...props} dark={dark} />;
}

export function FileFormatIcon(props: {
  readonly entry: Pick<FileEntry, "name" | "type">;
  readonly size: number;
  readonly className?: string | undefined;
}) {
  const dark = useRenderedAppearance() === "dark";
  const kind = fileKind(props.entry);
  const themed = useFileThemeArt(kind);
  const format = kind === "folder" ? "file" : kind;
  if (themed) {
    return (
      <span
        {...themed}
        aria-hidden
        data-pac-file-format={formatLabel(props.entry.name, format)}
        className={cn("block max-w-full shrink-0", props.className)}
        style={{ ...themed.style, width: props.size * 0.84, aspectRatio: "84 / 100" }}
      />
    );
  }
  return (
    <FileFormatArt
      name={props.entry.name}
      format={format}
      dark={dark}
      size={props.size}
      className={cn("block h-auto max-w-full shrink-0", props.className)}
    />
  );
}
