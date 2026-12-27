// 线性图标，16×16，描边 1.4，风格贴近飞书工具栏。
import React from "react";

type P = { size?: number; color?: string; className?: string; style?: React.CSSProperties };

const S = (d: React.ReactNode, vb = "0 0 16 16") =>
  function Icon({ size = 16, color = "currentColor", className, style }: P) {
    return (
      <svg width={size} height={size} viewBox={vb} fill="none" stroke={color} strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" className={className} style={style} aria-hidden>
        {d}
      </svg>
    );
  };

export const I = {
  fullscreen: S(<path d="M2 6V2h4m4 0h4v4m0 4v4h-4m-4 0H2v-4" />),
  undo: S(<><path d="M5 3.5 2.5 6 5 8.5" /><path d="M2.8 6h7.2a3.5 3.5 0 0 1 0 7H6.5" /></>),
  redo: S(<><path d="M11 3.5 13.5 6 11 8.5" /><path d="M13.2 6H6a3.5 3.5 0 0 0 0 7h3.5" /></>),
  brush: S(<><path d="M3 2.5h8.5v3.5H3z" /><path d="M11.5 4.2h1.8v3.3H7.6v2" /><path d="M6.6 9.5h2v4h-2z" /></>),
  eraser: S(<><path d="m6.2 13.5-3-3a1 1 0 0 1 0-1.4l6-6a1 1 0 0 1 1.4 0l3 3a1 1 0 0 1 0 1.4l-5.6 6" /><path d="M6.2 13.5h7.3" /><path d="m5.5 6.5 4.2 4.2" /></>),
  bold: S(<path d="M4.5 2.8h4.3a2.6 2.6 0 0 1 0 5.2H4.5zM4.5 8h5a2.6 2.6 0 0 1 0 5.2h-5z" strokeWidth={1.7} />),
  italic: S(<><path d="M7 2.8h5M4 13.2h5M9.5 2.8l-3 10.4" /></>),
  strike: S(<><path d="M2.5 8h11" /><path d="M11 4.5c-.4-1.2-1.6-1.9-3-1.9-1.8 0-3 .9-3 2.3 0 .9.5 1.6 1.6 2.1M5 11.3c.4 1.3 1.6 2 3.1 2 1.9 0 3.1-1 3.1-2.4 0-.5-.1-.9-.4-1.3" /></>),
  underline: S(<><path d="M4.5 2.5v5a3.5 3.5 0 0 0 7 0v-5" /><path d="M3.5 14h9" /></>),
  textColor: S(<><path d="M4.5 11 8 2.8 11.5 11M5.8 8h4.4" /></>),
  fill: S(<><path d="M7 2.2 12.6 7.8 8.2 12.2a1 1 0 0 1-1.4 0L2.6 8a1 1 0 0 1 0-1.4z" /><path d="M2.8 7.6h9.6" /><path d="M13.6 10.2s1.1 1.4 1.1 2.1a1.1 1.1 0 0 1-2.2 0c0-.7 1.1-2.1 1.1-2.1z" /></>),
  border: S(<><rect x="2.5" y="2.5" width="11" height="11" rx=".5" /><path d="M8 2.5v11M2.5 8h11" strokeDasharray="1.2 1.6" /></>),
  merge: S(<><rect x="2.5" y="2.5" width="11" height="11" rx=".5" /><path d="M5 8h6M6.5 6.3 5 8l1.5 1.7M9.5 6.3 11 8 9.5 9.7" /></>),
  alignLeft: S(<path d="M2.5 3.5h11M2.5 6.5h7M2.5 9.5h11M2.5 12.5h7" />),
  alignCenter: S(<path d="M2.5 3.5h11M4.5 6.5h7M2.5 9.5h11M4.5 12.5h7" />),
  alignRight: S(<path d="M2.5 3.5h11M6.5 6.5h7M2.5 9.5h11M6.5 12.5h7" />),
  vTop: S(<><path d="M2.5 2.5h11" /><path d="M8 13.5V5.5M5.5 8 8 5.5 10.5 8" /></>),
  vMiddle: S(<><path d="M2.5 8h11" /><path d="M8 2v3.5M6.3 4 8 5.6 9.7 4M8 14v-3.5M6.3 12 8 10.4 9.7 12" /></>),
  vBottom: S(<><path d="M2.5 13.5h11" /><path d="M8 2.5v8M5.5 8 8 10.5 10.5 8" /></>),
  wrap: S(<><path d="M2.5 3.5h11M2.5 12.5h4" /><path d="M2.5 8h9a2.2 2.2 0 0 1 0 4.5H9" /><path d="M10.3 11 8.8 12.5l1.5 1.5" /></>),
  overflow: S(<><path d="M2.5 3v10M13.5 3v10" /><path d="M5 8h8M11 6l2 2-2 2" /></>),
  clip: S(<><path d="M2.5 3v10M11 3v10" /><path d="M4.5 8h8.5" /></>),
  freeze: S(<><rect x="2.5" y="2.5" width="11" height="11" rx=".5" /><path d="M2.5 6h11M6 2.5v11" strokeWidth={1.8} /></>),
  filter: S(<path d="M2.5 3h11L9.3 8.2v4.6l-2.6 1V8.2z" />),
  sort: S(<><path d="M4.5 2.5v11M2.5 11.3l2 2.2 2-2.2" /><path d="M9 3.5h4.5M9 7h3.5M9 10.5h2.5" /></>),
  sortAsc: S(<><path d="M4.5 13.5v-11M2.5 4.7l2-2.2 2 2.2" /><path d="M9 3.5h2.5M9 7h3.5M9 10.5h4.5" /></>),
  sortDesc: S(<><path d="M4.5 2.5v11M2.5 11.3l2 2.2 2-2.2" /><path d="M9 3.5h4.5M9 7h3.5M9 10.5h2.5" /></>),
  condFormat: S(<><rect x="2.5" y="2.5" width="11" height="11" rx="1" /><path d="M2.5 6.2h11M6.2 6.2v7.3" /><path d="M8.5 9h3M8.5 11h2" /></>),
  dropdown: S(<><rect x="2.5" y="3.5" width="11" height="9" rx="1" /><path d="m8.6 7 1.4 1.5L11.4 7" /><path d="M4.8 8h2" /></>),
  checkbox: S(<><rect x="2.5" y="2.5" width="11" height="11" rx="2" /><path d="m5 8.2 2 2 4-4.2" /></>),
  chart: S(<><path d="M2.5 2.5v11h11" /><path d="M5.5 11V8M8.5 11V5M11.5 11V7" strokeWidth={1.8} /></>),
  pie: S(<><path d="M8 2.5a5.5 5.5 0 1 0 5.5 5.5H8z" /><path d="M10 1.8a4.8 4.8 0 0 1 4.2 4.2H10z" /></>),
  line: S(<><path d="M2.5 2.5v11h11" /><path d="m4.5 10 3-3.5 2 2 3.5-4" /></>),
  image: S(<><rect x="2.5" y="3" width="11" height="10" rx="1" /><circle cx="6" cy="6.5" r="1.1" /><path d="m3 12 3.5-3.5 2.5 2.5 1.5-1.5L13 12" /></>),
  fx: S(<><path d="M9.5 2.8c-1.8-.4-2.6.4-2.9 2L5.4 12c-.3 1.6-1.1 2.1-2.6 1.6" /><path d="M4.5 6.3h5" /><path d="m9.5 8.5 3.5 4M13 8.5l-3.5 4" /></>),
  sigma: S(<path d="M12 3H4l4.5 5L4 13h8" />),
  smile: S(<><circle cx="8" cy="8" r="6" /><path d="M5.5 9.5a3 3 0 0 0 5 0M6 6v.6M10 6v.6" /></>),
  comment: S(<><path d="M2.5 3.5h11v8h-6L4.5 14v-2.5h-2z" /><path d="M5.5 6.5h5M5.5 8.7h3" /></>),
  link: S(<><path d="M6.8 9.2a2.6 2.6 0 0 0 3.7 0l2.3-2.3a2.6 2.6 0 0 0-3.7-3.7l-.9.9" /><path d="M9.2 6.8a2.6 2.6 0 0 0-3.7 0L3.2 9.1a2.6 2.6 0 0 0 3.7 3.7l.9-.9" /></>),
  search: S(<><circle cx="7" cy="7" r="4.5" /><path d="m10.5 10.5 3 3" /></>),
  more: S(<><circle cx="3.5" cy="8" r=".6" fill="currentColor" /><circle cx="8" cy="8" r=".6" fill="currentColor" /><circle cx="12.5" cy="8" r=".6" fill="currentColor" /></>),
  refresh: S(<><path d="M13.5 6.5A5.6 5.6 0 0 0 3.7 4.4l-1.2 2m0-3.5v3.6h3.6M2.5 9.5a5.6 5.6 0 0 0 9.8 2.1l1.2-2m0 3.5V9.5H9.9" /></>),
  web: S(<><circle cx="8" cy="8" r="6.1" /><ellipse cx="8" cy="8" rx="2.8" ry="6.1" /><path d="M2 8h12" /></>),
  chevronDown: S(<path d="m4 6 4 4 4-4" />),
  chevronRight: S(<path d="m6 4 4 4-4 4" />),
  chevronLeft: S(<path d="M10 4 6 8l4 4" />),
  caret: S(<path d="M5 6.5h6L8 10z" fill="currentColor" stroke="none" />),
  plus: S(<path d="M8 3v10M3 8h10" />),
  minus: S(<path d="M3 8h10" />),
  menu: S(<path d="M2.5 4h11M2.5 8h11M2.5 12h11" />),
  star: S(<path d="m8 2.3 1.8 3.6 4 .6-2.9 2.8.7 4L8 11.4l-3.6 1.9.7-4-2.9-2.8 4-.6z" />),
  starFill: S(<path d="m8 2.3 1.8 3.6 4 .6-2.9 2.8.7 4L8 11.4l-3.6 1.9.7-4-2.9-2.8 4-.6z" fill="#ffc60a" stroke="#ffc60a" />),
  share: S(<><path d="M8.5 2.5h5v5" /><path d="M13.5 2.5 7 9" /><path d="M11.5 9.5v3a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3" /></>),
  save: S(<><path d="M2.5 3.5a1 1 0 0 1 1-1h7l3 3v7a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z" /><path d="M5 2.5v4h5v-4M5 13.5V10h6v3.5" /></>),
  back: S(<path d="M10 3 5 8l5 5" />),
  trash: S(<><path d="M2.5 4h11M6 4V2.5h4V4M4 4l.7 9.5h6.6L12 4" /><path d="M6.7 6.5v4.5M9.3 6.5v4.5" /></>),
  copy: S(<><rect x="5" y="5" width="8.5" height="8.5" rx="1" /><path d="M11 5V3.5a1 1 0 0 0-1-1H3.5a1 1 0 0 0-1 1V10a1 1 0 0 0 1 1H5" /></>),
  cut: S(<><circle cx="4.5" cy="11.5" r="2" /><circle cx="11.5" cy="11.5" r="2" /><path d="M6 10 12 2.5M10 10 4 2.5" /></>),
  paste: S(<><rect x="3" y="3" width="10" height="11" rx="1" /><path d="M6 3V2h4v1" /><path d="M5.5 7h5M5.5 9.5h3" /></>),
  download: S(<><path d="M8 2.5v8M4.8 7.5 8 10.7l3.2-3.2" /><path d="M2.5 11v2.5h11V11" /></>),
  upload: S(<><path d="M8 10.5v-8M4.8 5.7 8 2.5l3.2 3.2" /><path d="M2.5 11v2.5h11V11" /></>),
  history: S(<><path d="M2.6 8a5.4 5.4 0 1 0 1.6-3.8" /><path d="M2.5 2.5v2.8h2.8" /><path d="M8 5v3.2l2.2 1.4" /></>),
  close: S(<path d="m4 4 8 8M12 4l-8 8" />),
  check: S(<path d="m3 8.5 3.2 3L13 4.5" />),
  eye: S(<><path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z" /><circle cx="8" cy="8" r="2" /></>),
  eyeOff: S(<><path d="M2 2l12 12" /><path d="M6.3 4A6.7 6.7 0 0 1 8 3.5C12 3.5 14.5 8 14.5 8a12 12 0 0 1-1.9 2.4M10.5 11.8a6 6 0 0 1-2.5.7C4 12.5 1.5 8 1.5 8a12 12 0 0 1 2.4-2.8" /></>),
  yuan: S(<path d="M3.5 2.5 8 8l4.5-5.5M4 8h8M4 10.5h8M8 8v5.5" />),
  layers: S(<path d="m8 2 6 3.2L8 8.4 2 5.2 8 2ZM2 8l6 3.2L14 8M2 10.8 8 14l6-3.2" />),
  percent: S(<><path d="m3.5 12.5 9-9" /><circle cx="4.5" cy="4.5" r="1.6" /><circle cx="11.5" cy="11.5" r="1.6" /></>),
  decInc: S(<><path d="M2 12h.4" strokeWidth={2} /><text x="3.2" y="12" fontSize="6.5" stroke="none" fill="currentColor">.00</text><path d="M10.5 3.5h4M12.5 1.5v4" /></>),
  decDec: S(<><path d="M2 12h.4" strokeWidth={2} /><text x="3.6" y="12" fontSize="6.5" stroke="none" fill="currentColor">.0</text><path d="M10.5 3.5h4" /></>),
  insertRow: S(<><rect x="2.5" y="8" width="11" height="5.5" rx=".5" /><path d="M8 2v4M6 4h4" /></>),
  insertCol: S(<><rect x="2.5" y="2.5" width="5.5" height="11" rx=".5" /><path d="M12 6v4M10 8h4" /></>),
  deleteRow: S(<><rect x="2.5" y="5.5" width="11" height="5" rx=".5" /><path d="m6 6.5 4 3M10 6.5l-4 3" /></>),
  deleteCol: S(<><rect x="5.5" y="2.5" width="5" height="11" rx=".5" /><path d="m6.5 6 3 4M9.5 6l-3 4" /></>),
  lock: S(<><rect x="3" y="7" width="10" height="7" rx="1" /><path d="M5 7V5a3 3 0 0 1 6 0v2" /></>),
  hide: S(<><path d="M2 2l12 12" /><path d="M1.5 8S4 3.5 8 3.5c1 0 1.9.3 2.7.7M14.5 8s-2.5 4.5-6.5 4.5c-1 0-1.9-.3-2.7-.7" /></>),
  resize: S(<><path d="M2.5 8h11M4.5 6 2.5 8l2 2M11.5 6l2 2-2 2" /></>),
  clear: S(<><path d="M3 3.5h10M6.5 3.5 5.5 13M9.5 3.5l-1 4" /><path d="m10 10 3.5 3.5M13.5 10 10 13.5" /></>),
  dedupe: S(<><rect x="2.5" y="2.5" width="7" height="7" rx="1" /><rect x="6.5" y="6.5" width="7" height="7" rx="1" /><path d="m8.5 10 1.5 1.5 2-2.3" /></>),
  split: S(<><rect x="2.5" y="3.5" width="11" height="9" rx="1" /><path d="M8 3.5v9" strokeDasharray="1.2 1.4" /><path d="M4.5 8h2M9.5 8h2" /></>),
  calendar: S(<><rect x="2.5" y="3.5" width="11" height="10" rx="1" /><path d="M2.5 6.5h11M5.5 2v3M10.5 2v3" /></>),
  print: S(<><path d="M4.5 6V2.5h7V6" /><rect x="2.5" y="6" width="11" height="5" rx="1" /><path d="M4.5 9.5h7v4h-7z" /></>),
  gridlines: S(<><rect x="2.5" y="2.5" width="11" height="11" /><path d="M2.5 6.2h11M2.5 9.8h11M6.2 2.5v11M9.8 2.5v11" /></>),
  zoomIn: S(<><circle cx="7" cy="7" r="4.5" /><path d="m10.5 10.5 3 3M5 7h4M7 5v4" /></>),
  help: S(<><circle cx="8" cy="8" r="5.8" /><path d="M6.3 6.3a1.8 1.8 0 1 1 2.4 1.7c-.5.2-.7.6-.7 1.1v.4" /><circle cx="8" cy="11.4" r=".3" fill="currentColor" /></>),
  keyboard: S(<><rect x="1.5" y="4" width="13" height="8" rx="1" /><path d="M4 6.5h.5M6.5 6.5H7M9 6.5h.5M11.5 6.5h.5M4.5 9.5h7" /></>),
  dragDots: S(<><circle cx="6" cy="4" r=".7" fill="currentColor" /><circle cx="10" cy="4" r=".7" fill="currentColor" /><circle cx="6" cy="8" r=".7" fill="currentColor" /><circle cx="10" cy="8" r=".7" fill="currentColor" /><circle cx="6" cy="12" r=".7" fill="currentColor" /><circle cx="10" cy="12" r=".7" fill="currentColor" /></>),
  folder: S(<path d="M2 4.5a1 1 0 0 1 1-1h3.3l1.4 1.5H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z" />),
  agent: S(<><rect x="2.5" y="4.5" width="11" height="9" rx="3" /><path d="M8 2v2.5M5.8 8v1.5M10.2 8v1.5M1 8v2m14-2v2" /></>),
  clock: S(<><circle cx="8" cy="8" r="5.8" /><path d="M8 4.8V8l2.2 1.4" /></>),
  home: S(<><path d="M2.5 7.2 8 2.8l5.5 4.4V13a.5.5 0 0 1-.5.5H3a.5.5 0 0 1-.5-.5z" /><path d="M6.5 13.5V9.5h3v4" /></>),
  template: S(<><rect x="2.5" y="2.5" width="11" height="11" rx="1" /><path d="M2.5 6h11M6 6v7.5" /></>),
  protect: S(<path d="M8 2 13 4v4c0 3-2.2 5-5 6-2.8-1-5-3-5-6V4z" />),
  edit: S(<path d="m10.4 2.8 2.8 2.8M2.5 13.5l.7-3.2 8.1-8.1a1.2 1.2 0 0 1 1.7 0l.8.8a1.2 1.2 0 0 1 0 1.7l-8.1 8.1-3.2.7Z" />),
  validation: S(<><rect x="2.5" y="2.5" width="11" height="11" rx="1" /><path d="m5.3 8.2 1.8 1.8 3.6-3.8" /></>),
};

/** 飞书风格的绿色表格图标 */
export function SheetLogo({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden>
      <rect x="2" y="2" width="20" height="20" rx="4" fill="#34c724" />
      <path d="M6.5 7.5h11v9h-11z" fill="none" stroke="#fff" strokeWidth="1.5" />
      <path d="M6.5 10.5h11M6.5 13.5h11M10.5 7.5v9" stroke="#fff" strokeWidth="1.2" />
    </svg>
  );
}
