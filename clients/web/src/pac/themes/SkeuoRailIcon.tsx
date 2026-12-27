import { useId } from "react";

import type { RailSlot } from "./theme.logic";

// Light, body, shade and the rolled edge. The light is above and to the left.
const finishes = {
  violet: ["#e1ceff", "#aa80ff", "#7540e5", "#4925a7"],
  blue: ["#a4edff", "#56adff", "#4368ef", "#3731bb"],
  coral: ["#ffd0cc", "#ff8e98", "#f65380", "#ac295f"],
  amber: ["#fff6b9", "#ffda66", "#ffad23", "#d7740a"],
  orange: ["#ffe3a2", "#ffae52", "#ff7127", "#b84315"],
  mint: ["#bdffed", "#48dfc9", "#04b0b0", "#006683"],
  pearl: ["#ffffff", "#eeefff", "#bfbce4", "#756ba4"],
} as const;

const materials = {
  computers: ["violet", "blue"],
  chats: ["blue", "pearl"],
  bots: ["mint", "violet"],
  work: ["violet", "coral"],
  files: ["amber", "orange"],
  create: ["orange", "violet"],
  space: ["mint", "blue"],
  desktop: ["violet", "pearl"],
} as const satisfies Record<RailSlot, readonly [keyof typeof finishes, keyof typeof finishes]>;

function artwork(slot: RailSlot, body: string, accent: string) {
  switch (slot) {
    case "computers":
      return (
        <g fill="none" strokeWidth="3.8">
          <path d="M10 9 13.6 5a4.5 4.5 0 0 1 6.4 6.4L16.3 15" stroke={body} />
          <path d="M14 15 10.4 19a4.5 4.5 0 0 1-6.4-6.4L7.7 9" stroke={accent} />
          <path d="m8.6 15.4 6.8-6.8" stroke={body} strokeWidth="3.1" />
          <path
            d="m3.4 14 3.9-4.6M12.6 5q2.6-3.4 5.6-2M8.6 14.8l6.2-6.3"
            stroke={finishes.pearl[0]}
            opacity=".63"
            strokeWidth=".95"
          />
        </g>
      );
    case "chats":
      return (
        <>
          <path
            fill={body}
            d="M12 2C5.6 2 1.5 6 1.5 11c0 2.9 1.2 5.2 3.6 6.9l-1 3.1c-.3.9.4 1.5 1.3 1.1l4.9-2.3 1.7.1c6.4 0 10.5-3.9 10.5-8.9S18.4 2 12 2Z"
          />
          <path
            d="M4 8.9Q6 3.2 14 3.7"
            fill="none"
            stroke={finishes.pearl[0]}
            strokeWidth="1.2"
            opacity=".66"
          />
          {[7, 12, 17].map((x) => (
            <circle key={x} cx={x} cy="11.3" r="1.7" fill={accent} />
          ))}
        </>
      );
    case "bots":
      return (
        <>
          <path d="M12 7V3.6" fill="none" stroke={accent} strokeWidth="2.2" />
          <circle cx="12" cy="2.9" r="1.9" fill={accent} />
          <rect x=".9" y="11" width="4" height="6.4" rx="2" fill={accent} />
          <rect x="19.1" y="11" width="4" height="6.4" rx="2" fill={accent} />
          <rect x="3" y="6.4" width="18" height="15.4" rx="5" fill={body} />
          <path
            d="M5 11.2Q5 8 8.4 8h5.4"
            fill="none"
            stroke={finishes.pearl[0]}
            strokeWidth="1.1"
            opacity=".68"
          />
          {[8.6, 15.4].map((x) => (
            <circle key={x} cx={x} cy="13.4" r="1.7" fill={finishes.pearl[0]} />
          ))}
          <path d="M9.4 17.7h5.2" fill="none" stroke={finishes.pearl[0]} strokeWidth="1.4" />
        </>
      );
    case "work":
      return (
        <>
          <circle cx="10" cy="6.2" r="4.9" fill={body} />
          <path
            fill={body}
            d="M1.2 18.7C1.8 15 5.5 12.6 10 12.6q1.4 0 2.6.3l-2.3 5.6H7.7q-2.3 0-2.4 2.5H3.6q-2.8 0-2.4-2.3Z"
          />
          <path
            d="M7.2 5.5Q7.9 3 10.5 3M3.2 18q1.6-3.7 6.6-3.7"
            fill="none"
            stroke={finishes.pearl[0]}
            opacity=".68"
          />
          <path
            fill={accent}
            d="M7.6 19.7h3.6l2.6-6.1q.4-1 1.6-1h6q1.9 0 1.2 1.8l-2.5 6.3q-.5 1.3-2 1.3H7.6a1.15 1.15 0 0 1 0-2.3Z"
          />
          <path d="m14.1 16 1-2.1h5.5" stroke={finishes.pearl[0]} opacity=".72" fill="none" />
          <ellipse cx="17.4" cy="17.3" rx="1.1" ry="1" fill={finishes.pearl[0]} opacity=".9" />
        </>
      );
    case "files":
      return (
        <>
          <path
            fill={accent}
            d="M1.4 6.5Q1.4 3 5 3h3.5c2.2 0 2.2 2.5 4.4 2.5h5.6Q22 5.5 22 9v9q0 3-3 3H5q-3.6 0-3.6-3.5Z"
          />
          <rect x="3.5" y="7.4" width="16.5" height="10" rx="1.8" fill={finishes.pearl[0]} />
          <path
            fill={body}
            d="M1.7 12.1C1.5 10 2.3 9 4.5 9h15.4c2.3 0 3.2 1.1 2.9 3.2l-.9 6.1Q21.5 21 18.6 21H5.9q-3.2 0-3.5-3Z"
          />
          <path
            d="M3.2 11.6q0-1.3 1.9-1.3h14.4"
            stroke={finishes.pearl[0]}
            opacity=".72"
            fill="none"
          />
        </>
      );
    case "create":
      return (
        <>
          {[
            { x: 1.5, y: 1.5, fill: body },
            { x: 13, y: 1.5, fill: accent },
            { x: 1.5, y: 13, fill: accent },
            { x: 13, y: 13, fill: body },
          ].map(({ x, y, fill }) => (
            <g key={`${x}-${y}`} transform={`translate(${x} ${y})`}>
              <rect width="9.5" height="9.5" rx="2.9" fill={fill} />
              <path
                d="M1.6 3.4q0-1.9 2-1.9h2.6"
                stroke={finishes.pearl[0]}
                opacity=".65"
                fill="none"
              />
            </g>
          ))}
        </>
      );
    case "space":
      return (
        <>
          {[accent, body].map((fill, index) => (
            <path
              key={fill}
              transform={`translate(0 ${index === 0 ? 5 : 0})`}
              fill={fill}
              d="m2.9 10.5 7.6 3.6a3.5 3.5 0 0 0 3 0l7.6-3.6.9.45a1.2 1.2 0 0 1 0 2.2l-8.5 4.1a3.5 3.5 0 0 1-3 0L2 13.15a1.2 1.2 0 0 1 0-2.2Z"
            />
          ))}
          <path
            fill={body}
            d="M10.5 1.8a3.5 3.5 0 0 1 3 0L22 5.9a1.3 1.3 0 0 1 0 2.4l-8.5 4.1a3.5 3.5 0 0 1-3 0L2 8.3a1.3 1.3 0 0 1 0-2.4Z"
          />
          <path d="m4 6.8 7-3.4q1-.5 2 0" fill="none" stroke={finishes.pearl[0]} opacity=".7" />
        </>
      );
    case "desktop":
      return (
        <>
          <path
            fill={accent}
            d="M9.5 16h5l.7 3.5h1.6a1.2 1.2 0 0 1 0 2.4H7.2a1.2 1.2 0 0 1 0-2.4h1.6Z"
          />
          <rect x="1" y="2.5" width="22" height="15.6" rx="3.6" fill={accent} />
          <rect x="2.7" y="4.1" width="18.6" height="11.7" rx="2.2" fill={body} />
          <path
            fill={finishes.pearl[0]}
            opacity=".25"
            d="M2.7 6.3q0-2.2 2.2-2.2h12L7 15.8H4.9q-2.2 0-2.2-2.2Z"
          />
          <path d="M4.2 7q0-1.4 1.6-1.4h4" stroke={finishes.pearl[0]} opacity=".7" fill="none" />
        </>
      );
  }
}

export function SkeuoRailIcon({ slot, size }: { readonly slot: RailSlot; readonly size: number }) {
  const id = useId();
  return (
    <svg
      aria-hidden
      data-pac-theme-icon="3d"
      data-slot={slot}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      strokeLinecap="round"
      style={{ flex: "none", filter: "drop-shadow(0 1px 1px #22134d38)" }}
    >
      <defs>
        {materials[slot].map((finish, index) => {
          const [light, base, shade, edge] = finishes[finish];
          return (
            <linearGradient key={finish} id={`${id}-${index}`} x1=".35" y1="0" x2=".57" y2="1">
              <stop stopColor={light} />
              <stop offset=".34" stopColor={base} />
              <stop offset=".8" stopColor={shade} />
              <stop offset="1" stopColor={edge} />
            </linearGradient>
          );
        })}
      </defs>
      {artwork(slot, `url(#${id}-0)`, `url(#${id}-1)`)}
    </svg>
  );
}
