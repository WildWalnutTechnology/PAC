import { FileIcon, FolderIcon } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";

import { cn } from "~/lib/utils";
import { isPacProduct } from "../product";
import { useThemeIcon } from "../themes/themeStore";
import { themeImageCssUrl, useReadyThemeImage } from "../themes/useReadyThemeImage";
import { fileKind, type FileKind } from "./files.logic";

/** Only replace the artwork. Its caller still owns the hit target and aspect ratio. */
export function useFileThemeArt(kind: FileKind) {
  const icon = useThemeIcon(`file.${kind}`);
  const ready = useReadyThemeImage(icon?.src, icon?.mode === "mask");
  if (!ready || !icon) return null;
  const image = `${themeImageCssUrl(icon.src)} center / contain no-repeat`;
  const style: CSSProperties =
    icon.mode === "mask" ? { backgroundColor: "currentColor", mask: image } : { background: image };
  return { "data-pac-theme-icon": icon.mode, "data-pac-themed-file": kind, style };
}

/** Small picker rows, file lists and the Agent library keep their original fallback glyphs. */
export function FileListGlyph({
  name,
  directory,
  size = 16,
  className,
  children,
}: {
  readonly name: string;
  readonly directory?: boolean;
  readonly size?: number;
  readonly className?: string | undefined;
  readonly children?: ReactNode;
}) {
  const kind = fileKind({ name, type: directory ? "dir" : "file" });
  const themed = useFileThemeArt(kind);
  const classes = cn("shrink-0 text-muted-foreground", className);
  if (themed) {
    return (
      <span
        {...themed}
        aria-hidden
        className={cn("inline-block", classes)}
        style={{ ...themed.style, width: size, height: size }}
      />
    );
  }
  const Icon = directory ? FolderIcon : FileIcon;
  return children ?? <Icon size={size} className={classes} />;
}

/** A single PAC hook for upstream attachment chips, tabs and workspace entries. */
export function useThemedPathIcon(props: {
  readonly pathValue: string;
  readonly kind: "file" | "directory";
  readonly className?: string;
}) {
  const themed = useFileThemeArt(
    fileKind({
      name: props.pathValue,
      type: props.kind === "directory" ? "dir" : "file",
    }),
  );
  if (!themed || !isPacProduct()) return null;
  return (
    <span {...themed} aria-hidden className={cn("inline-block size-4 shrink-0", props.className)} />
  );
}
