import { createContext, use, useId, type ReactNode } from "react";

import { fileFormat, formatLabel, type FileFormat } from "./fileFormat";

type FormatColors = readonly [
  paperTint: string,
  paperBottom: string,
  edgeBottom: string,
  badgeTop: string,
  badgeBottom: string,
];

// The gradient stops and drawing coordinates come from Paper 22B.
const formatColors: Record<
  FileFormat,
  { light: FormatColors; dark: readonly [...FormatColors, badgeInk: string] }
> = {
  image: {
    light: ["#f8dbdb", "#f8e3e2", "#e0bdc0", "#BD3537", "#A62333"],
    dark: ["#623236", "#50272e", "#865451", "#FFA198", "#F57772", "#251318"],
  },
  audio: {
    light: ["#dce0fa", "#e4e6f9", "#c3c4e6", "#4857C5", "#3845AD"],
    dark: ["#343a67", "#292e57", "#555c8a", "#AAB6FF", "#7F91F5", "#14192D"],
  },
  sheet: {
    light: ["#e1eedb", "#e8f1e3", "#c4d4c0", "#437D37", "#356D2A"],
    dark: ["#415538", "#2d3e2b", "#607950", "#BDEB9C", "#96CC71", "#162116"],
  },
  doc: {
    light: ["#daebfa", "#e3eff8", "#bdd3e5", "#2869A4", "#21578A"],
    dark: ["#334f67", "#213c56", "#537188", "#A5D9FF", "#79BDF5", "#112031"],
  },
  pdf: {
    light: ["#f6dee5", "#f6e6ec", "#e1c3cd", "#A43B5B", "#92304C"],
    dark: ["#5d3745", "#4b2835", "#845b66", "#FFB0C5", "#F184A2", "#2A1420"],
  },
  slides: {
    light: ["#f8e3da", "#f8e9e3", "#dfc9c0", "#A6502E", "#984123"],
    dark: ["#614336", "#4a3029", "#866458", "#FFC19B", "#F69E6C", "#2B1811"],
  },
  video: {
    light: ["#eae2f8", "#efe9f7", "#d4c6e2", "#7547A3", "#643A93"],
    dark: ["#4a3e65", "#382a50", "#6f5e85", "#D8BFFF", "#B493F1", "#241831"],
  },
  archive: {
    light: ["#f5ecdb", "#f6f0e4", "#dcd1bd", "#896218", "#755318"],
    dark: ["#5c4d33", "#463925", "#7e6e4e", "#F7D890", "#E3BD6D", "#281D0E"],
  },
  code: {
    light: ["#d8eeed", "#e4f2f1", "#bdd3d2", "#28766D", "#20635D"],
    dark: ["#305152", "#223e3f", "#4c7673", "#95E4DB", "#6CCFC2", "#122623"],
  },
  file: {
    light: ["#e4e7ed", "#eceef3", "#c8cdd5", "#596577", "#4B5668"],
    dark: ["#484a54", "#343943", "#5f6572", "#C2CBDC", "#A3AEC2", "#1A202A"],
  },
};

const glyphs: Record<FileFormat | "vector" | "terminal" | "brackets", ReactNode> = {
  image: (
    <>
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <circle cx="9" cy="9" r="2" />
      <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
    </>
  ),
  audio: (
    <>
      <path d="M9 18V5l12-2v13" />
      <ellipse cx="6" cy="18" rx="3" ry="2" />
      <ellipse cx="18" cy="16" rx="3" ry="2" />
    </>
  ),
  sheet: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M3 10h18M3 15h18m-12-5v10m6-10v10" />
    </>
  ),
  doc: <path d="M5 5h14M5 10h14M5 15h10M5 20h12" />,
  pdf: <path d="M4 7V5h16v2M12 5v14m-3 0h6" />,
  slides: <path d="M2 3h20M5 3v11a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V3M12 16v5m-4 0 4-3 4 3" />,
  video: (
    <>
      <rect x="2" y="5" width="20" height="14" rx="2" />
      <path d="m10 9 5 3-5 3z" />
    </>
  ),
  archive: (
    <>
      <path d="M7 3h8l4 4v12a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm2 2h2m0 3h2m-4 3h2m0 3h2" />
      <rect x="9" y="16" width="4" height="3" rx="1" />
    </>
  ),
  code: <path d="m8 6-6 6 6 6m8-12 6 6-6 6m-2-14-4 16" />,
  terminal: <path d="m4 6 6 6-6 6m9 0h7" />,
  brackets: (
    <path d="M9 3H7a2 2 0 0 0-2 2v4a3 3 0 0 1-3 3 3 3 0 0 1 3 3v4a2 2 0 0 0 2 2h2m6-18h2a2 2 0 0 1 2 2v4a3 3 0 0 0 3 3 3 3 0 0 0-3 3v4a2 2 0 0 1-2 2h-2" />
  ),
  vector: (
    <>
      <rect x="3" y="3" width="5" height="5" rx="1" />
      <rect x="16" y="3" width="5" height="5" rx="1" />
      <rect x="3" y="16" width="5" height="5" rx="1" />
      <rect x="16" y="16" width="5" height="5" rx="1" />
      <path d="M8 5.5h8M8 18.5h8m-10.5-2.5V8m13 8V8" />
    </>
  ),
  file: (
    <path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8l6 6v12a2 2 0 0 1-2 2Zm8-20v5a1 1 0 0 0 1 1h5" />
  ),
};

const extensionGlyphs: ReadonlyMap<string, "vector" | "terminal" | "brackets"> = new Map([
  ["SVG", "vector"],
  ["SH", "terminal"],
  ["JSON", "brackets"],
]);

const GridPaletteId = createContext<string | null>(null);
const formats = Object.keys(formatColors) as FileFormat[];

function FormatGradients({
  id,
  format,
  dark,
}: {
  readonly id: string;
  readonly format: FileFormat;
  readonly dark: boolean;
}) {
  const [paperTint, paperBottom, edgeBottom, badgeTop, badgeBottom] =
    formatColors[format][dark ? "dark" : "light"];
  return (
    <defs>
      <linearGradient id={`${id}-paper`} x1=".7" y1="0" x2=".24" y2="1">
        <stop stopColor={dark ? "#25252B" : "#FFFFFF"} />
        <stop offset=".45" stopColor={dark ? "#1D1D23" : "#FCFCFD"} />
        <stop offset=".84" stopColor={paperTint} />
        <stop offset="1" stopColor={paperBottom} />
      </linearGradient>
      <linearGradient id={`${id}-edge`} x1="0" y1="0" x2="1" y2="1">
        <stop stopColor={dark ? "#9D9DA2" : "#ABABAF"} />
        <stop offset=".52" stopColor={dark ? "#383840" : "#D5D5DA"} />
        <stop offset="1" stopColor={edgeBottom} />
      </linearGradient>
      <linearGradient id={`${id}-fold`} x1="0" y1="0" x2="1" y2="1">
        <stop stopColor={dark ? "#61616D" : "#FFFFFF"} />
        <stop offset="1" stopColor={dark ? "#383841" : "#E7E7ED"} />
      </linearGradient>
      <linearGradient id={`${id}-crease`} x1="0" y1="0" x2="0" y2="1">
        <stop stopColor={dark ? "#58585F" : "#C8C8CC"} />
        <stop offset="1" stopColor={dark ? "#4C4C56" : "#9C9CA8"} />
      </linearGradient>
      <linearGradient id={`${id}-badge`} x1="0" y1="0" x2=".25" y2="1">
        <stop stopColor={badgeTop} />
        <stop offset="1" stopColor={badgeBottom} />
      </linearGradient>
    </defs>
  );
}

/** Keep each grid's paint servers in the same document as its icons. A
 * tiny grid needs fewer nodes if each file keeps its own gradients. */
export function FileArtPalette({
  dark,
  count,
  children,
}: {
  readonly dark: boolean;
  readonly count: number;
  readonly children: ReactNode;
}) {
  const id = useId();
  const shared = count > formats.length;
  return (
    <GridPaletteId value={shared ? id : null}>
      {shared && (
        <svg width="0" height="0" aria-hidden="true" className="pointer-events-none absolute">
          {formats.map((format) => (
            <FormatGradients key={format} id={`${id}-${format}`} format={format} dark={dark} />
          ))}
        </svg>
      )}
      {children}
    </GridPaletteId>
  );
}

export function FileFormatArt({
  name,
  format = fileFormat(name),
  dark,
  size,
  className,
}: {
  readonly name: string;
  readonly format?: FileFormat;
  readonly dark: boolean;
  readonly size: number;
  readonly className?: string | undefined;
}) {
  const local = useId();
  const group = use(GridPaletteId);
  const extension = formatLabel(name, format);
  const id = group ? `${group}-${format}` : local;
  const badgeInk = dark ? formatColors[format].dark[5] : "#FFFFFF";
  const glyph = extensionGlyphs.get(extension) ?? format;
  const fontSize = extension.length >= 7 ? 9.8 : extension.length >= 5 ? 11.8 : 12;

  return (
    <svg
      aria-hidden="true"
      data-pac-file-format={extension}
      className={className}
      width={size * 0.84}
      height={size}
      viewBox="0 0 84 100"
    >
      {!group && <FormatGradients id={id} format={format} dark={dark} />}
      <path
        d="M20 8h34l20 20v56c0 6.1-4.9 11-11 11H20c-6.1 0-11-4.9-11-11V19c0-6.1 4.9-11 11-11Z"
        fill={`url(#${id}-edge)`}
      />
      <path
        d="M20 9H53.586L73 28.414V84a10 10 0 0 1-10 10H20a10 10 0 0 1-10-10V19A10 10 0 0 1 20 9Z"
        fill={`url(#${id}-paper)`}
      />
      <path d="M54 9.414L72.586 28H60a6 6 0 0 1-6-6Z" fill={`url(#${id}-fold)`} />
      <path
        d="M54 9.414L55.05 10.464V22a4.95 4.95 0 0 0 4.95 4.95h11.536L72.586 28H60a6 6 0 0 1-6-6Z"
        fill={`url(#${id}-crease)`}
      />
      <g
        transform="translate(23 30) scale(1.56)"
        fill="none"
        stroke={dark ? "#F1F3F7" : "#26262D"}
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {glyphs[glyph]}
      </g>
      <rect x="16" y="70" width="51" height="19" rx="5" fill={`url(#${id}-badge)`} />
      <foreignObject x="16" y="70" width="51" height="19">
        <div
          className="flex h-full items-center justify-center font-pac-mono leading-4.75 font-normal"
          style={{
            color: badgeInk,
            fontSize,
            letterSpacing: extension.length >= 7 ? "-0.045em" : "0.04em",
          }}
        >
          {extension}
        </div>
      </foreignObject>
    </svg>
  );
}
