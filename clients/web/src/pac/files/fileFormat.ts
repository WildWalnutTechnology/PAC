export type FileFormat =
  | "sheet"
  | "doc"
  | "pdf"
  | "image"
  | "slides"
  | "code"
  | "archive"
  | "audio"
  | "video"
  | "file";

const KIND_PATTERNS: ReadonlyArray<readonly [FileFormat, RegExp]> = [
  ["sheet", /\.(xlsx?|csv|tsv|numbers|ods)$/i],
  ["pdf", /\.pdf$/i],
  ["image", /\.(png|jpe?g|gif|webp|svg|heic|avif|bmp|tiff?)$/i],
  ["slides", /\.(pptx?|key|odp)$/i],
  ["doc", /\.(docx?|md|markdown|txt|rtf|pages|odt)$/i],
  ["audio", /\.(mp3|wav|m4a|ogg|flac|aac)$/i],
  ["video", /\.(mp4|mov|webm|mkv|m4v)$/i],
  ["archive", /\.(zip|tar|gz|tgz|7z|rar|bz2|xz)$/i],
  [
    "code",
    /\.(ts|tsx|js|jsx|mjs|py|go|rs|java|kt|c|h|cpp|rb|php|swift|sh|sql|json|ya?ml|toml|html|css)$/i,
  ],
];

export function fileFormat(name: string): FileFormat {
  for (const [kind, pattern] of KIND_PATTERNS) if (pattern.test(name)) return kind;
  return "file";
}

export function formatLabel(name: string, format: FileFormat): string {
  return format === "file"
    ? "FILE"
    : (/\.([a-z0-9]{1,8})$/i.exec(name)?.[1]?.toUpperCase() ?? "FILE");
}
