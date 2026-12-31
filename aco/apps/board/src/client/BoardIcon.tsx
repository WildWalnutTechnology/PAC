// The line icons in the Pa3 Board artboards share one stroke and inherit active colors.
const paths = {
  back: (
    <>
      <path d="m15 18-6-6 6-6" />
    </>
  ),
  plus: (
    <>
      <path d="M5 12h14" /> <path d="M12 5v14" />
    </>
  ),
  search: (
    <>
      <path d="m21 21-4.34-4.34" /> <circle cx="11" cy="11" r="8" />
    </>
  ),
  down: (
    <>
      <path d="m6 9 6 6 6-6" />
    </>
  ),
  undo: (
    <>
      <path d="M9 14 4 9l5-5" />{" "}
      <path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11" />
    </>
  ),
  more: (
    <>
      <circle cx="12" cy="12" r="1" /> <circle cx="19" cy="12" r="1" />{" "}
      <circle cx="5" cy="12" r="1" />
    </>
  ),
  copy: (
    <>
      <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />{" "}
      <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
    </>
  ),
  color: (
    <>
      <path d="M12 22a1 1 0 0 1 0-20 10 9 0 0 1 10 9 5 5 0 0 1-5 5h-2.25a1.75 1.75 0 0 0-1.4 2.8l.3.4a1.75 1.75 0 0 1-1.4 2.8z" />{" "}
      <circle cx="13.5" cy="6.5" r=".5" /> <circle cx="17.5" cy="10.5" r=".5" />{" "}
      <circle cx="6.5" cy="12.5" r=".5" /> <circle cx="8.5" cy="7.5" r=".5" />
    </>
  ),
  front: (
    <>
      <path d="M5 3h14" /> <path d="m18 13-6-6-6 6" /> <path d="M12 7v14" />
    </>
  ),
  delete: (
    <>
      <path d="M10 11v6" /> <path d="M14 11v6" />{" "}
      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" /> <path d="M3 6h18" />{" "}
      <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
    </>
  ),
  fit: (
    <>
      <path d="M3 7V5a2 2 0 0 1 2-2h2" /> <path d="M17 3h2a2 2 0 0 1 2 2v2" />{" "}
      <path d="M21 17v2a2 2 0 0 1-2 2h-2" /> <path d="M7 21H5a2 2 0 0 1-2-2v-2" />
    </>
  ),
  pointer: (
    <>
      <path d="M4.037 4.688a.495.495 0 0 1 .651-.651l16 6.5a.5.5 0 0 1-.063.947l-6.124 1.58a2 2 0 0 0-1.438 1.435l-1.579 6.126a.5.5 0 0 1-.947.063z" />
    </>
  ),
  hand: (
    <>
      <path d="M18 11V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2" />{" "}
      <path d="M14 10V4a2 2 0 0 0-2-2a2 2 0 0 0-2 2v2" />{" "}
      <path d="M10 10.5V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2v8" />{" "}
      <path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15" />
    </>
  ),
  pen: (
    <>
      <path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z" />
    </>
  ),
  shapes: (
    <>
      <path d="M8.3 10a.7.7 0 0 1-.626-1.079L11.4 3a.7.7 0 0 1 1.198-.043L16.3 8.9a.7.7 0 0 1-.572 1.1Z" />{" "}
      <rect x="3" y="14" width="7" height="7" rx="1" /> <circle cx="17.5" cy="17.5" r="3.5" />
    </>
  ),
  mind: (
    <>
      <path d="m10.586 5.414-5.172 5.172" /> <path d="m18.586 13.414-5.172 5.172" />{" "}
      <path d="M6 12h12" /> <circle cx="12" cy="20" r="2" /> <circle cx="12" cy="4" r="2" />{" "}
      <circle cx="20" cy="12" r="2" /> <circle cx="4" cy="12" r="2" />
    </>
  ),
  text: (
    <>
      <path d="M12 4v16" /> <path d="M4 7V5a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v2" />{" "}
      <path d="M9 20h6" />
    </>
  ),
  close: (
    <>
      <path d="M18 6 6 18" /> <path d="m6 6 12 12" />
    </>
  ),
  image: (
    <>
      <rect width="18" height="18" x="3" y="3" rx="2" ry="2" /> <circle cx="9" cy="9" r="2" />{" "}
      <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
    </>
  ),
  arrow: (
    <>
      <path d="M5 12h14" /> <path d="m12 5 7 7-7 7" />
    </>
  ),
  markdown: (
    <>
      <path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" />{" "}
      <path d="M14 2v5a1 1 0 0 0 1 1h5" /> <path d="M10 9H8" /> <path d="M16 13H8" />{" "}
      <path d="M16 17H8" />
    </>
  ),
  next: (
    <>
      <path d="m9 18 6-6-6-6" />
    </>
  ),
  mermaid: (
    <>
      <rect width="8" height="8" x="3" y="3" rx="2" /> <path d="M7 11v4a2 2 0 0 0 2 2h4" />{" "}
      <rect width="8" height="8" x="13" y="13" rx="2" />
    </>
  ),
  check: (
    <>
      <path d="M20 6 9 17l-5-5" />
    </>
  ),
  redo: <path d="m15 14 5-5-5-5M20 9H9.5a5.5 5.5 0 0 0 0 11H13" />,
  minus: <path d="M5 12h14" />,
  list: <path d="M4 5h1m4 0h11M4 12h1m4 0h11M4 19h1m4 0h11" />,
  rectangle: <rect x="3" y="5" width="18" height="14" rx="2" />,
  ellipse: <circle cx="12" cy="12" r="9" />,
  diamond: <path d="m12 2 10 10-10 10L2 12Z" />,
  triangle: <path d="M12 3 22 20H2Z" />,
  eraser: <path d="M8 21 2 15 15 2l7 7-12 12H8Zm-1-11 7 7m-5 4h13" />,
  grid: (
    <>
      <rect x="3" y="3" width="7" height="7" rx="1" />
      <rect x="14" y="3" width="7" height="7" rx="1" />
      <rect x="3" y="14" width="7" height="7" rx="1" />
      <rect x="14" y="14" width="7" height="7" rx="1" />
    </>
  ),
};
export type BoardIconName = keyof typeof paths;

export function BoardIcon({ icon, size = 22 }: { icon: BoardIconName; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.85"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[icon]}
    </svg>
  );
}
