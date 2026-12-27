import React from "react";
import { I as mapIcons, base, mk, type P } from "@t3tools/pac-mindmap/icons";

export const I = {
  ...mapIcons,
  pin: mk(<path d="m5 3 8 8m-7-7 4-2 4 4-2 4m-7-5-3 2 7 7 2-3M2 14l4-4" />),
  folder: mk(<path d="M1.5 4a1 1 0 0 1 1-1h4l1.5 2h5.5a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z" />),
  grid: mk(<path d="M2 2h12v12H2zM8 2v12M2 8h12" />),
  createDoc: () => (
    <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
      <path fill="#5483ff" d="M2 3h12a6 6 0 0 1 6 6v12H8a6 6 0 0 1-6-6z" />
      <circle cx="17" cy="16" r="7" fill="#1456f0" stroke="var(--bg)" strokeWidth="2" />
      <path d="M14 16h6m-3-3v6" stroke="white" strokeWidth="1.6" />
    </svg>
  ),
  uploadDoc: () => (
    <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
      <path fill="#ff811a" d="M6 20a6 6 0 0 1-1-12 8 8 0 0 1 15 1 5.7 5.7 0 0 1-2 11z" />
      <circle cx="17" cy="16" r="6.5" fill="#e66600" stroke="var(--bg)" strokeWidth="2" />
      <path d="M17 19v-6m-2.5 2.5L17 13l2.5 2.5" fill="none" stroke="white" strokeWidth="1.5" />
    </svg>
  ),
  templates: () => (
    <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="7" cy="14" r="6" fill="#635bff" />
      <rect x="9" y="2" width="11" height="12" rx="2" transform="rotate(15 14 8)" fill="#ffca04" />
      <path d="m14 10 8 12H8z" fill="#f54a45" stroke="#f54a45" strokeLinejoin="round" />
    </svg>
  ),
  home: mk(<path d="M2.5 7.2 8 2.8l5.5 4.4V13a.6.6 0 0 1-.6.6H9.8V10H6.2v3.6H3.1a.6.6 0 0 1-.6-.6z" />),
  star: mk(<path d="m8 2.2 1.8 3.7 4 .6-2.9 2.8.7 4L8 11.4l-3.6 1.9.7-4L2.2 6.5l4-.6z" />),
  starFill: ({ size, className }: P) => (
    <svg {...base(size)} className={className} fill="#ffb200" stroke="#ffb200" aria-hidden="true">
      <path d="m8 2.2 1.8 3.7 4 .6-2.9 2.8.7 4L8 11.4l-3.6 1.9.7-4L2.2 6.5l4-.6z" />
    </svg>
  ),
  clock: mk(
    <>
      <circle cx="8" cy="8" r="5.8" />
      <path d="M8 4.8V8l2.2 1.4" />
    </>,
  ),
  docBlue: ({ size = 16, className }: P) => (
    <svg width={size} height={size} viewBox="0 0 16 16" className={className} aria-hidden="true">
      <path d="M3.6 1.2h5.9L13 4.7v9.5c0 .4-.3.6-.6.6H3.6c-.3 0-.6-.2-.6-.6V1.8c0-.4.3-.6.6-.6z" fill="#3370ff" />
      <path d="M9.5 1.2v3c0 .3.2.5.5.5h3" fill="#7fa6ff" />
      <path d="M5.2 8h5.6M5.2 10.4h5.6M5.2 12.6h3.4" stroke="#fff" strokeWidth="1.1" strokeLinecap="round" />
    </svg>
  ),
  caret: ({ size = 10, className }: P) => (
    <svg width={size} height={size} viewBox="0 0 10 10" className={className} aria-hidden="true">
      <path d="M3 1.8 7 5 3 8.2z" fill="currentColor" />
    </svg>
  ),
  sidebar: mk(
    <>
      <rect x="2" y="2.6" width="12" height="10.8" rx="1.4" />
      <path d="M6 2.8v10.4" />
    </>,
  ),
  history: mk(
    <>
      <path d="M2.6 8A5.4 5.4 0 1 0 4.2 4.2" />
      <path d="M2.4 2.6v2.6H5M8 5.2V8l2 1.3" />
    </>,
  ),
  share: mk(
    <>
      <path d="M8 10V2.4M5.2 5 8 2.2 10.8 5" />
      <path d="M3.4 8.6v4.2a.8.8 0 0 0 .8.8h7.6a.8.8 0 0 0 .8-.8V8.6" />
    </>,
  ),
  qr: mk(<path d="M2.4 2.4h4.2v4.2H2.4zM9.4 2.4h4.2v4.2H9.4zM2.4 9.4h4.2v4.2H2.4zM9.4 9.4h1.6V11M13.6 9.4v1.8M9.4 13.6h1.8v-1M13.6 13.2v.4" />),
  compose: mk(<path d="M8 2.5H4A1.5 1.5 0 0 0 2.5 4v8A1.5 1.5 0 0 0 4 13.5h8a1.5 1.5 0 0 0 1.5-1.5V8M12 2a1.4 1.4 0 0 1 2 2L8.3 9.7l-2.7.7.7-2.7Z" />),
  print: mk(
    <>
      <path d="M4.4 5.6V2.4h7.2v3.2" />
      <rect x="2.2" y="5.6" width="11.6" height="5.6" rx="1" />
      <path d="M4.4 9.4h7.2v4.2H4.4z" />
    </>,
  ),
  info: mk(
    <>
      <circle cx="8" cy="8" r="5.8" />
      <path d="M8 7.2v3.8M8 5h.01" />
    </>,
  ),
  find: mk(
    <>
      <circle cx="6.8" cy="6.8" r="4" />
      <path d="m9.8 9.8 3.6 3.6M5 6.8h3.6" />
    </>,
  ),
  toc: mk(<path d="M2.6 4h10.8M5 8h8.4M5 12h8.4M2.6 8h.01M2.6 12h.01" />),
  move: mk(<path d="M2.4 4.6a1 1 0 0 1 1-1h3l1.4 1.6h4.8a1 1 0 0 1 1 1v6.2a1 1 0 0 1-1 1H3.4a1 1 0 0 1-1-1zM7 9.2h4M9.4 7.4 11.2 9.2l-1.8 1.8" />),
  thumb: mk(
    <path d="M5 7.2v6.2H3a.6.6 0 0 1-.6-.6V7.8a.6.6 0 0 1 .6-.6zM5 7.2 7.6 2.4a1.4 1.4 0 0 1 1.6 1.4l-.4 2.6h3.4a1.2 1.2 0 0 1 1.2 1.4l-.9 4.6a1.2 1.2 0 0 1-1.2 1H5" />,
  ),
  thumbFill: ({ size, className }: P) => (
    <svg {...base(size)} className={className} fill="#3370ff" stroke="#3370ff" aria-hidden="true">
      <path d="M5 7.2v6.2H3a.6.6 0 0 1-.6-.6V7.8a.6.6 0 0 1 .6-.6zM5 7.2 7.6 2.4a1.4 1.4 0 0 1 1.6 1.4l-.4 2.6h3.4a1.2 1.2 0 0 1 1.2 1.4l-.9 4.6a1.2 1.2 0 0 1-1.2 1H5" />
    </svg>
  ),
  arrowUp: mk(<path d="M8 13V3M4 7l4-4 4 4" />),
  help: mk(
    <>
      <circle cx="8" cy="8" r="5.8" />
      <path d="M6.3 6.3a1.8 1.8 0 1 1 2.5 1.6c-.5.3-.8.6-.8 1.2v.3M8 11.4h.01" />
    </>,
  ),
  alignLeft: mk(<path d="M2.6 3.6h10.8M2.6 6.5h7M2.6 9.4h10.8M2.6 12.3h7" />),
  alignCenter: mk(<path d="M2.6 3.6h10.8M4.5 6.5h7M2.6 9.4h10.8M4.5 12.3h7" />),
  alignRight: mk(<path d="M2.6 3.6h10.8M6.4 6.5h7M2.6 9.4h10.8M6.4 12.3h7" />),
  strike: mk(<path d="M2.6 8h10.8M10.8 4.6c-.4-1.2-1.6-1.9-2.9-1.9-1.6 0-2.8.9-2.8 2.2 0 .9.5 1.5 1.3 1.9M5 11.2c.4 1.3 1.6 2.1 3.1 2.1 1.7 0 3-1 3-2.4 0-.5-.1-.9-.4-1.2" />),
  code: mk(<path d="M5.4 4.4 1.8 8l3.6 3.6M10.6 4.4 14.2 8l-3.6 3.6M9.2 2.8 6.8 13.2" />),
  table: mk(
    <>
      <rect x="2.2" y="2.6" width="11.6" height="10.8" rx="1.2" />
      <path d="M2.2 6.2h11.6M2.2 9.8h11.6M6.1 2.6v10.8M10 2.6v10.8" />
    </>,
  ),
  drag: ({ size = 16, className }: P) => (
    <svg width={size} height={size} viewBox="0 0 16 16" className={className} fill="currentColor" aria-hidden="true">
      <circle cx="6" cy="3.6" r="1.1" />
      <circle cx="10" cy="3.6" r="1.1" />
      <circle cx="6" cy="8" r="1.1" />
      <circle cx="10" cy="8" r="1.1" />
      <circle cx="6" cy="12.4" r="1.1" />
      <circle cx="10" cy="12.4" r="1.1" />
    </svg>
  ),
  attach: mk(<path d="m13 7.4-5.2 5.2a3.2 3.2 0 0 1-4.5-4.5l5.6-5.6a2.1 2.1 0 0 1 3 3L6.4 11a1 1 0 0 1-1.5-1.5l5-5" />),
  formula: mk(<path d="M11.8 3H4.2l4 5-4 5h7.6" />),
  // 主页列表：筛选 / 显示设置 / 显示隐藏 / 视图更多
  filter: mk(<path d="M2.5 3.5h11L9.2 8.6v4.2l-2.4-1.2v-3z" />),
  display: mk(<path d="M2.5 4h11M2.5 8h7M2.5 12h5M12 9.5v4M10 11.5h4" />),
  eye: mk(
    <>
      <path d="M1.8 8s2.3-4.2 6.2-4.2S14.2 8 14.2 8s-2.3 4.2-6.2 4.2S1.8 8 1.8 8z" />
      <circle cx="8" cy="8" r="1.9" />
    </>,
  ),
  eyeOff: mk(<path d="M2.4 6.6c1 1.3 3 2.9 5.6 2.9s4.6-1.6 5.6-2.9M4.4 8.8 3.2 10.4M8 9.5v1.9M11.6 8.8l1.2 1.6" />),
  moreV: mk(<path d="M8 3.4h.01M8 8h.01M8 12.6h.01" strokeWidth="2.2" />),
  columns: mk(
    <>
      <rect x="2" y="2.6" width="5" height="10.8" rx="1" />
      <rect x="9" y="2.6" width="5" height="10.8" rx="1" />
    </>,
  ),
  calendar: mk(
    <>
      <rect x="2.2" y="3.2" width="11.6" height="10.4" rx="1.2" />
      <path d="M2.2 6.6h11.6M5.2 1.8v2.6M10.8 1.8v2.6" />
    </>,
  ),
  user: mk(
    <>
      <circle cx="8" cy="5.4" r="2.6" />
      <path d="M3 13.6c.6-2.6 2.6-4 5-4s4.4 1.4 5 4" />
    </>,
  ),
  callout: mk(
    <>
      <rect x="2" y="3" width="12" height="10" rx="1.6" />
      <path d="M5 6.4h6M5 9.4h4" />
    </>,
  ),
  divider: mk(<path d="M2 8h12M4 4.6h8M4 11.4h8" strokeDasharray="0" />),
  ordered: mk(
    <>
      <path d="M6.6 4h6.8M6.6 8h6.8M6.6 12h6.8" />
      <path d="M2.4 3.2 3.4 2.6v3M2.4 7.4a1 1 0 0 1 2 .2c0 .8-2 1.4-2 2.2h2M2.4 11h1.4l-.8 1 .1.1a.8.8 0 1 1-.7 1.3" strokeWidth="1" />
    </>,
  ),
  globe: mk(
    <>
      <circle cx="8" cy="8" r="5.8" />
      <path d="M2.2 8h11.6M8 2.2c1.6 1.7 2.4 3.6 2.4 5.8S9.6 12.1 8 13.8C6.4 12.1 5.6 10.2 5.6 8S6.4 3.9 8 2.2Z" />
    </>,
  ),
  video: mk(
    <>
      <rect x="1.8" y="3.4" width="12.4" height="9.2" rx="1.6" />
      <path d="m6.6 6 3.4 2-3.4 2z" />
    </>,
  ),
  button: mk(
    <>
      <rect x="1.8" y="4.4" width="12.4" height="7.2" rx="3.6" />
      <path d="M5.4 8h5.2" />
    </>,
  ),
  timer: mk(<path d="M8 14a5.2 5.2 0 1 0 0-10.4A5.2 5.2 0 0 0 8 14ZM8 6v2.8l1.8 1.2M6.4 1.8h3.2M12.4 4l.9-.9" />),
  poll: mk(<path d="M2.6 13.4h10.8M4 11V7.4M7 11V3.6M10 11V6M13 11V8.8" strokeWidth="1.6" />),
  flow: mk(
    <>
      <rect x="5.4" y="1.8" width="5.2" height="3.4" rx=".8" />
      <rect x="1.8" y="10.8" width="5.2" height="3.4" rx=".8" />
      <rect x="9" y="10.8" width="5.2" height="3.4" rx=".8" />
      <path d="M8 5.2V8M4.4 10.8V8h7.2v2.8" />
    </>,
  ),
  present: mk(
    <>
      <rect x="1.8" y="2.4" width="12.4" height="8.4" rx="1.2" />
      <path d="M8 10.8v2.8M5.4 13.6h5.2M6.8 5l2.8 1.6-2.8 1.6z" />
    </>,
  ),
  sync: mk(<path d="M13 6.2A5.2 5.2 0 0 0 3.4 5M3 9.8a5.2 5.2 0 0 0 9.6 1.2M3.2 2.4v2.8H6M12.8 13.6v-2.8H10" />),
  form: mk(
    <>
      <rect x="2.6" y="1.8" width="10.8" height="12.4" rx="1.4" />
      <path d="M5.2 5h5.6M5.2 8h5.6M5.2 11h3" />
    </>,
  ),
  event: mk(
    <>
      <rect x="2" y="3" width="12" height="11" rx="1.4" />
      <path d="M2 6.4h12M5.2 1.8v2.4M10.8 1.8v2.4M5 9.2h2.4v2.2H5z" />
    </>,
  ),
  translate: mk(<path d="M2 3.6h6.4M5.2 2v1.6M3.4 3.6c.6 2.4 2.2 4.2 4.4 5.2M7 3.6c-.6 2.6-2.4 4.6-4.8 5.6M8.6 14l2.6-6.4 2.6 6.4M9.4 12.2h3.6" />),
  sparkle: mk(<path d="M8 2.2 9.3 6.7 13.8 8 9.3 9.3 8 13.8 6.7 9.3 2.2 8l4.5-1.3zM12.6 1.8l.4 1.2 1.2.4-1.2.4-.4 1.2-.4-1.2-1.2-.4 1.2-.4z" />),
  bell: mk(<path d="M4 10.6V7a4 4 0 0 1 8 0v3.6l1.2 1.6H2.8zM6.6 13.8a1.5 1.5 0 0 0 2.8 0" />),
  bellOff: mk(<path d="M4 10.6V7a4 4 0 0 1 6.8-2.8M12 7v3.6l1.2 1.6H5M6.6 13.8a1.5 1.5 0 0 0 2.8 0M2.4 2.4l11.2 11.2" />),
  lock: mk(
    <>
      <rect x="3" y="7" width="10" height="7" rx="1.4" />
      <path d="M5.2 7V5a2.8 2.8 0 0 1 5.6 0v2" />
    </>,
  ),
  suggest: mk(<path d="M10.6 2.8 13.2 5.4 6 12.6l-3.2.6.6-3.2zM9 14h5" />),
  backlink: mk(<path d="M6.6 9.4 9.4 6.6M7.4 4.2l1-1a2.5 2.5 0 0 1 3.5 3.5l-1 1M8.6 11.8l-1 1a2.5 2.5 0 0 1-3.5-3.5l1-1M1.8 3.4h2.4M3 2.2v2.4" />),
  numbered: mk(<path d="M6.6 4h6.8M6.6 8h6.8M6.6 12h6.8M2.2 2.8h1.4v2.6M2.4 7.2h1.6L2.4 9h1.8M2.2 11h1.8l-1 1.2a.8.8 0 1 1-.8 1.2" strokeWidth="1.1" />),
  timeline: mk(
    <>
      <path d="M4 1.8v12.4" />
      <circle cx="4" cy="4.2" r="1.4" />
      <circle cx="4" cy="11.4" r="1.4" />
      <path d="M7 3.4h6.4M7 5.4h4M7 10.6h6.4M7 12.6h4" />
    </>,
  ),
  glossary: mk(<path d="M3 2.4h7.6a1.4 1.4 0 0 1 1.4 1.4v10H4.4A1.4 1.4 0 0 1 3 12.4zM3 12.4a1.4 1.4 0 0 1 1.4-1.4H12M5.8 5.2h3.6M5.8 7.6h2.4" />),
  typeset: mk(<path d="M2.4 3.4h6.4M5.6 3.4v9.2M9.6 8.4h4M11.6 8.4v4.2M2.2 13.6l1.2-1.2M13.6 2.2l-2.4 2.4" />),
  batchFormat: mk(<path d="M3 2.6h8.4v3.2H3zM11.4 4.2h1.6v3.4H7.6v2M6.6 9.6h2v4.4h-2z" />),
  // 文档小组件：四个斜放的小方块
  widget: mk(<path d="M5 1.8 8.2 5 5 8.2 1.8 5zM11 1.8 14.2 5 11 8.2 7.8 5zM5 7.8 8.2 11 5 14.2 1.8 11zM11 7.8 14.2 11 11 14.2 7.8 11z" />),
  manage: mk(<path d="M2 4h8M2 8h5M2 12h5M12 9.2a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6zM12 7.4v1.8M12 12.8v1.8M10.2 11H8.4M15.6 11h-1.8" />),
  advFilter: mk(<path d="M2.5 4.2h11M4.5 8h7M6.5 11.8h3" />),
  batch: mk(
    <>
      <path d="M6.5 4.2h7M6.5 8h7M6.5 11.8h7" />
      <rect x="2.2" y="2.8" width="2.6" height="2.6" rx="0.5" />
      <rect x="2.2" y="6.7" width="2.6" height="2.6" rx="0.5" />
      <rect x="2.2" y="10.6" width="2.6" height="2.6" rx="0.5" />
    </>,
  ),
};

export function HeadingIcon({ level, size = 16 }: { level: number; size?: number }) {
  return (
    <span className="h-icon" style={{ fontSize: size * 0.72 }}>
      H<sub>{level}</sub>
    </span>
  );
}
