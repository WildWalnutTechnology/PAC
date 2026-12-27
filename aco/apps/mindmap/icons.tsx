// 线性图标（16px 网格，1.4 描边），风格对齐飞书文档的工具栏图标。

import React from "react";

export type P = { size?: number; className?: string };

export const base = (size = 16) => ({
  width: size,
  height: size,
  viewBox: "0 0 16 16",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.3,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
});

export function mk(paths: React.ReactNode) {
  return ({ size, className }: P) => (
    <svg {...base(size)} className={className} aria-hidden="true">
      {paths}
    </svg>
  );
}

export const I = {
  trash: mk(
    <>
      <path d="M2.8 4.2h10.4M6.2 4.2V2.8h3.6v1.4M4 4.2l.6 9a.8.8 0 0 0 .8.8h5.2a.8.8 0 0 0 .8-.8l.6-9" />
      <path d="M6.6 6.8v4.6M9.4 6.8v4.6" />
    </>,
  ),
  search: mk(
    <>
      <circle cx="7.2" cy="7.2" r="4.4" />
      <path d="m10.5 10.5 3 3" />
    </>,
  ),
  plus: mk(<path d="M8 3v10M3 8h10" />),
  more: ({ size, className }: P) => (
    <svg {...base(size)} className={className} fill="currentColor" stroke="none" aria-hidden="true">
      <circle cx="3.5" cy="8" r="1.2" />
      <circle cx="8" cy="8" r="1.2" />
      <circle cx="12.5" cy="8" r="1.2" />
    </svg>
  ),
  doc: mk(
    <>
      <path d="M4 1.8h5.4L12.6 5v9a.6.6 0 0 1-.6.6H4a.6.6 0 0 1-.6-.6V2.4a.6.6 0 0 1 .6-.6z" />
      <path d="M9.2 1.9V5.2h3.3M5.6 8.2h4.8M5.6 10.8h3.4" />
    </>,
  ),
  chevronDown: mk(<path d="m4 6 4 4 4-4" />),
  chevronLeft: mk(<path d="M10 3.5 5.5 8l4.5 4.5" />),
  chevronRight: mk(<path d="m6 3.5 4.5 4.5L6 12.5" />),
  comment: mk(<path d="M2.6 3.6a1 1 0 0 1 1-1h8.8a1 1 0 0 1 1 1v6.6a1 1 0 0 1-1 1H7.2l-3 2.4v-2.4h-.6a1 1 0 0 1-1-1z" />),
  link: mk(
    <>
      <path d="M6.8 9.2a2.6 2.6 0 0 0 3.7 0l2.2-2.2a2.6 2.6 0 0 0-3.7-3.7l-.8.8" />
      <path d="M9.2 6.8a2.6 2.6 0 0 0-3.7 0L3.3 9a2.6 2.6 0 0 0 3.7 3.7l.8-.8" />
    </>,
  ),
  copy: mk(
    <>
      <rect x="5.2" y="5.2" width="8.2" height="8.2" rx="1.2" />
      <path d="M10.8 5.2V3.6a1 1 0 0 0-1-1H3.6a1 1 0 0 0-1 1v6.2a1 1 0 0 0 1 1h1.6" />
    </>,
  ),
  cut: mk(
    <>
      <circle cx="4.4" cy="11.6" r="1.8" />
      <circle cx="11.6" cy="11.6" r="1.8" />
      <path d="M5.8 10.4 12 2.6M10.2 10.4 4 2.6" />
    </>,
  ),
  edit: mk(<path d="M10.6 2.8 13.2 5.4 6 12.6l-3.2.6.6-3.2z" />),
  download: mk(
    <>
      <path d="M8 2.4V10M5.2 7.2 8 10l2.8-2.8" />
      <path d="M3 11.4v1.4a.8.8 0 0 0 .8.8h8.4a.8.8 0 0 0 .8-.8v-1.4" />
    </>,
  ),
  upload: mk(
    <>
      <path d="M8 10.4V2.8M5.2 5.6 8 2.8l2.8 2.8" />
      <path d="M3 11.4v1.4a.8.8 0 0 0 .8.8h8.4a.8.8 0 0 0 .8-.8v-1.4" />
    </>,
  ),
  width: mk(
    <>
      <path d="M2 3v10M14 3v10M4.6 8h6.8M6 6.4 4.4 8 6 9.6M10 6.4l1.6 1.6-1.6 1.6" />
    </>,
  ),
  fontSize: mk(<path d="M2.4 12.6 5.6 4l3.2 8.6M3.6 9.8h4M10 12.6l2-5.2 2 5.2M10.7 11h2.6" />),
  keyboard: mk(
    <>
      <rect x="1.8" y="3.8" width="12.4" height="8.4" rx="1.2" />
      <path d="M4.4 6.4h.01M6.8 6.4h.01M9.2 6.4h.01M11.6 6.4h.01M4.4 8.6h.01M11.6 8.6h.01M6 10h4" />
    </>,
  ),
  template: mk(
    <>
      <rect x="2.4" y="2.4" width="11.2" height="11.2" rx="1.4" />
      <path d="M2.4 6h11.2M6.4 6v7.6" />
    </>,
  ),
  importIcon: mk(
    <>
      <path d="M9.4 2H4a.6.6 0 0 0-.6.6v10.8a.6.6 0 0 0 .6.6h8a.6.6 0 0 0 .6-.6V5.2z" />
      <path d="M8 6.6v4.6M5.8 9 8 11.2 10.2 9" />
    </>,
  ),
  restore: mk(
    <>
      <path d="M3 8a5 5 0 1 0 1.6-3.7" />
      <path d="M2.8 2.6v2.8h2.8" />
    </>,
  ),
  close: mk(<path d="m4 4 8 8M12 4l-8 8" />),
  check: mk(<path d="m3.2 8.4 3 3 6.6-6.8" />),
  image: mk(
    <>
      <rect x="2" y="2.8" width="12" height="10.4" rx="1.2" />
      <circle cx="5.6" cy="6.2" r="1.1" />
      <path d="m2.4 11.6 3.4-3.2 2.4 2.2 2-1.8 3.4 3" />
    </>,
  ),
  smile: mk(
    <>
      <circle cx="8" cy="8" r="5.8" />
      <path d="M5.6 9.4a2.8 2.8 0 0 0 4.8 0M6 6.4h.01M10 6.4h.01" />
    </>,
  ),
  indent: mk(<path d="M6.6 3.6h6.8M6.6 6.5h6.8M6.6 9.4h6.8M2.6 12.3h10.8M2.6 5.2l2 1.6-2 1.6" />),
  outdent: mk(<path d="M6.6 3.6h6.8M6.6 6.5h6.8M6.6 9.4h6.8M2.6 12.3h10.8M4.6 5.2l-2 1.6 2 1.6" />),
  bold: mk(<path d="M4.4 2.8h4.2a2.5 2.5 0 0 1 0 5H4.4zM4.4 7.8h4.8a2.7 2.7 0 0 1 0 5.4H4.4z" />),
  italic: mk(<path d="M6.6 2.8h5M4.4 13.2h5M9.6 2.8 6.4 13.2" />),
  underline: mk(<path d="M4.4 2.6v4.6a3.6 3.6 0 0 0 7.2 0V2.6M3.4 13.6h9.2" />),
  textColor: mk(<path d="M4.2 11.2 8 2.8l3.8 8.4M5.4 8.6h5.2" />),
  quote: mk(<path d="M3 3.4v9.2M6 4.6h7M6 8h7M6 11.4h4.6" />),
  bullet: mk(<path d="M6.2 4h7.2M6.2 8h7.2M6.2 12h7.2M3 4h.01M3 8h.01M3 12h.01" strokeWidth="1.6" />),
  task: mk(
    <>
      <rect x="2.4" y="2.4" width="11.2" height="11.2" rx="2" />
      <path d="m5.2 8.2 2 2 3.8-4" />
    </>,
  ),
  selectAll: mk(<>
    <path d="M5 2H2v3m9-3h3v3M2 11v3h3m6 0h3v-3" />
    <path d="m5 8 2 2 4-4" />
  </>),
  relation: mk(<>
    <circle cx="3" cy="12.5" r="1.7" />
    <path d="M3 10.8V8a4 4 0 0 1 4-4h6.5M11 1.5 13.5 4 11 6.5" />
  </>),
  swap: mk(<path d="M2 5h12m-3-3 3 3-3 3m3 3H2m3 3-3-3 3-3" />),
  text: mk(<path d="M3 3.4h10M8 3.4v9.6" />),
  board: mk(
    <>
      <rect x="2.2" y="2.8" width="11.6" height="10.4" rx="1.4" />
      <path d="M5 10.6c1.2-2.2 2.4-3.2 3.7-3s2.4 1.8 3.3 1.4" />
      <circle cx="10.8" cy="5.5" r=".9" />
    </>,
  ),
  undo: mk(<path d="M6 2.7 2.2 6.5 6 10.3M2.5 6.5H10a3.4 3.4 0 0 1 0 6.8H7.5" />),
  redo: mk(<path d="m10 2.7 3.8 3.8-3.8 3.8m3.5-3.8H6a3.4 3.4 0 0 0 0 6.8h2.5" />),
  minus: mk(<path d="M3 8h10" />),
  fit: mk(<path d="M2 6V2h4m4 0h4v4m0 4v4h-4m-4 0H2v-4M5 6h6v4H5z" />),
  branch: mk(<path d="M2 6h4v4H2zm4 2h2m2-5H8v10h2m0-12h4v4h-4zm0 10h4v4h-4z" />),
  palette: mk(
    <>
      <path d="M8 1.7a6.3 6.3 0 1 0 0 12.6c1.5 0 2.1-1.2 1.4-2.3-1-1.6.6-2.8 2.4-2.6 3 .3 3.3-2.6 1.5-5A6.3 6.3 0 0 0 8 1.7Z" />
      <path d="M5 6.1h.01M8 4.5h.01M11.1 6h.01M4.8 9.5h.01" strokeWidth="2" />
    </>,
  ),
  mindmap: mk(
    <>
      <rect x="5.7" y="6" width="4.6" height="4" rx="1" />
      <path d="M5.7 8H3.2M10.3 8h2.5M3.2 4.8v6.4M12.8 4.8v6.4M2.2 4.8h2M2.2 11.2h2M11.8 4.8h2M11.8 11.2h2" />
    </>,
  ),
  expand: mk(<path d="M9 2.8h4.2V7M13.2 2.8 8.8 7.2M7 13.2H2.8V9M2.8 13.2l4.4-4.4" />),
  shrink: mk(<path d="M13.2 7V2.8H8.8M13.2 2.8 8.8 7.2M2.8 9v4.2H7M2.8 13.2l4.4-4.4" />),
  fold: mk(<path d="M4 6l4 4 4-4" />),
  target: mk(
    <>
      <circle cx="8" cy="8" r="5.8" />
      <circle cx="8" cy="8" r="3" />
      <path d="M8 8h.01" strokeWidth="2" />
    </>,
  ),
};
