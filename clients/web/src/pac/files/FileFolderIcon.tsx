import { useId, type ReactNode } from "react";

import { useFileThemeArt } from "./FileThemeIcon";
import type { FileKind } from "./files.logic";
import "./fileFolderIcon.css";

/** Grid previews use the Paper master’s 154-unit coordinate system. */
export function FileFolderIcon(props: {
  size: number;
  className?: string | undefined;
  contents?: ReactNode;
  preview?: { readonly kind: FileKind; readonly format: string | null };
}) {
  const gradient = useId();
  const themed = useFileThemeArt("folder");
  const bounds = { width: props.size, height: (props.size * 136) / 154 };
  if (themed) {
    return (
      <span
        {...themed}
        aria-hidden
        data-pac-file-folder=""
        className={props.className}
        style={{ ...themed.style, ...bounds }}
      />
    );
  }
  const preview = props.preview;
  const format = preview?.format;
  const badgeWidth = (format?.length ?? 0) * 7.38 + 10.6;
  return (
    <span
      aria-hidden="true"
      data-pac-file-folder=""
      data-folder-preview={preview?.kind ?? "file"}
      className={props.className}
      style={bounds}
    >
      <svg viewBox="0 0 154 136" data-folder-part="back">
        <defs>
          <radialGradient id={`${gradient}-shadow`}>
            <stop stopColor="var(--folder-shadow)" />
            <stop offset="1" stopColor="var(--folder-shadow)" stopOpacity="0" />
          </radialGradient>
          <linearGradient
            id={`${gradient}-lining`}
            gradientUnits="userSpaceOnUse"
            x1="54"
            y1="23"
            x2="68"
            y2="86"
          >
            <stop stopColor="var(--folder-back)" />
            <stop offset="1" stopColor="var(--folder-lining-shadow)" />
          </linearGradient>
        </defs>
        <ellipse cx="77" cy="133" rx="72" ry="5" fill={`url(#${gradient}-shadow)`} />
        <path
          d="M4 38Q4 23 19 23H56C63 23 66 24.5 71.5 28.5L76 31.5Q80.5 35 87 35H136Q150 35 150 50V62L147 104Q146 119 133 119H21Q8 119 7 104L4 62Z"
          fill={`url(#${gradient}-lining)`}
          stroke="var(--folder-back-rim)"
          strokeWidth="1.2"
        />
      </svg>
      {props.contents && <span data-folder-pocket="">{props.contents}</span>}
      <svg viewBox="0 0 154 136" data-folder-part="sides">
        <path
          d="M5 56Q9 60 12 67L18 84v17H6ZM149 46Q145 50 142 56l-6 16v23h12Z"
          fill={`url(#${gradient}-lining)`}
        />
      </svg>
      <svg viewBox="0 0 154 136" data-folder-part="front">
        <defs>
          <linearGradient id={gradient} x1="28%" y1="0%" x2="48%" y2="100%">
            <stop stopColor="var(--folder-top)" />
            <stop offset=".84" stopColor="var(--folder-bottom)" />
            <stop offset="1" stopColor="var(--folder-bottom-shadow)" />
          </linearGradient>
          <linearGradient id={`${gradient}-turn`} x2="0%" y2="100%">
            <stop stopColor="var(--color-white)" stopOpacity="0" />
            <stop offset=".4" stopColor="var(--color-white)" stopOpacity=".035" />
            <stop offset="1" stopColor="var(--color-black)" stopOpacity=".08" />
          </linearGradient>
          <linearGradient id={`${gradient}-edge`} x1="0%" y1="0%" x2="58%" y2="100%">
            <stop stopColor="var(--folder-lip)" />
            <stop offset=".4" stopColor="var(--folder-rim)" />
            <stop offset="1" stopColor="var(--folder-edge-shadow)" />
          </linearGradient>
          <linearGradient id={`${gradient}-format`} x2="25%" y2="100%">
            <stop stopColor="var(--folder-format-top)" />
            <stop offset="100%" stopColor="var(--folder-format-bottom)" />
          </linearGradient>
        </defs>
        <g fill="none" stroke="var(--color-black)" strokeLinejoin="round">
          <path
            d="M2 82q0-16 11-16h40q9 0 16-5l5-3q6-4 13-4h54q11 0 12 12"
            opacity=".07"
            strokeWidth="2"
          />
        </g>
        <path
          id={`${gradient}-face`}
          d="M13 68h40q9 0 16-5l5-3q6-4 13-4h53q13 0 13 13l-1.6 50q-.4 15-13.4 15H16q-13 0-13.6-14L1 83q-.5-15 12-15Z"
          fill={`url(#${gradient})`}
          stroke={`url(#${gradient}-edge)`}
          strokeWidth="1.2"
        />
        <clipPath id={`${gradient}-clip`}>
          <use href={`#${gradient}-face`} />
        </clipPath>
        <g clipPath={`url(#${gradient}-clip)`}>
          <path
            d="M1 113q2 7 12 8.2c35 2.9 86 3.4 127 .1 7-.6 10-3.7 13-9.8V136H1Z"
            fill={`url(#${gradient}-turn)`}
          />
        </g>
        <path
          d="M3 77q2-7.8 10.2-7.8H53q9.5 0 16.6-5.1l5-3q5.8-3.9 12.4-3.9h52.8q7 0 10.3 5.5-4-4.1-10.6-4.1H87.2q-6.6 0-12 3.8l-5 3Q62.6 71 53 71H13.6Q6 71 3 77Z"
          fill="var(--folder-lip)"
        />
        {format && (
          <g>
            <rect
              x="12"
              y="107"
              width={badgeWidth}
              height="18"
              rx="9"
              fill={`url(#${gradient}-format)`}
            />
            <text data-folder-format="" x={12 + badgeWidth / 2} y="121" textAnchor="middle">
              {format}
            </text>
          </g>
        )}
      </svg>
    </span>
  );
}
