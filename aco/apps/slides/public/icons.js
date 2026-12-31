const shapes = {
  plus: '<path d="M12 4v16M4 12h16"/>',
  recent: '<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>',
  library: '<path d="M3 3h18M4 3v12a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V3M12 16v5m-5-1 5-4 5 4"/>',
  layout:
    '<rect x="3" y="3" width="18" height="6" rx="1"/><rect x="3" y="13" width="7" height="8" rx="1"/><rect x="14" y="13" width="7" height="8" rx="1"/>',
  undo: '<path d="M9 5 4 10l5 5M5 10h9a5 5 0 0 1 0 10h-2"/>',
  redo: '<path d="m15 5 5 5-5 5m4-5h-9a5 5 0 0 0 0 10h2"/>',
  play: '<path d="M6 5q0-3 3-1l11 7q2 1 0 2l-11 7q-3 2-3-1Z"/>',
  paint: '<path d="m3 14 7 7 5-8-5-5-7 6ZM8 10l6 6m-2-6 6-7q4-1 3 3l-7 6M3 14l-1 5 3 3 5-1"/>',
  shapes:
    '<rect x="3" y="13" width="7" height="7" rx="1.5"/><circle cx="17" cy="16.5" r="3.5"/><path d="m12 2-4 7h8z"/>',
  effects: '<path d="m3 18 14-14 3 3L6 21zM14 7l3 3M6 2v6M3 5h6m8 9v6m-3-3h6"/>',
  export:
    '<path d="M7 9V4a1 1 0 0 1 1-1h8l4 4v13a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1v-2M15 3v5h5M3 13h12M7 9l-4 4 4 4"/>',
  check: '<path d="m5 12 5 5L20 7"/>',
  text: '<path d="M3 7V4h18v3M12 4v16m-4 0h8"/>',
  picture:
    '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8" cy="8" r="2"/><path d="m4 20 10-10 7 7"/>',
  table: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18M3 9h18M3 15h18"/>',
  chart: '<path d="M3 3v18h18M7 16V9m5 7V4m5 12v-5"/>',
  link: '<path d="M14 7h3a5 5 0 0 1 0 10h-3M10 7H7a5 5 0 0 0 0 10h3m-2-5h8"/>',
  copy: '<rect x="8" y="8" width="13" height="13" rx="3"/><path d="M4 15q-2 0-2-3V6a4 4 0 0 1 4-4h6q3 0 3 2"/>',
  print: '<path d="M6 8V3h12v5M6 17H3V9h18v8h-3 M6 14h12v7H6zM17 11h1"/>',
  document: '<path d="M5 3h10l5 5v13H5zM14 3v6h6M8 13h8m-8 4h8"/>',
  none: '<circle cx="12" cy="12" r="9"/><path d="m6 6 12 12"/>',
  fade: '<circle cx="9" cy="9" r="6.5"/><circle cx="15" cy="15" r="6.5"/>',
  rise: '<path d="m5 11 7-7 7 7m-7-7v16"/>',
  fly: '<path d="M9 5h10v10M19 5 5 19"/>',
  next: '<path d="m9 6 6 6-6 6"/>',
  slides:
    '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M12 17v4m-4 0 4-3 4 3M7 12l3-3 3 2 4-4"/>',
  files:
    '<rect x="6" y="5" width="14" height="15" rx="2"/><path d="M3 15V5a3 3 0 0 1 3-3h10M10 10h6m-6 4h4"/>',
  star: '<path d="m12 3 2.8 5.6 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.5l6.2-.9z"/>',
  trash: '<path d="M3 6h18M9 6V4h6v2M6 6l1 14h10l1-14m-8 4v6m4-6v6"/>',
  cloud: '<path d="M7 18a5 5 0 1 1 1-9 6 6 0 0 1 11 2 3.6 3.6 0 0 1-1 7Z"/>',
  open: '<path d="M3 17V6a1 1 0 0 1 1-1h5l2 2h8v3M3 18l3-7h15l-3 8H4Z"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  back: '<path d="m14 5-7 7 7 7"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 17v4h16v-4"/>',
  save: '<path d="M4 3h13l4 4v14H3V3zm3 0v6h9V3M7 21v-8h10v8"/>',
  commands:
    '<path d="M9 9h6v6H9zM9 9H6a3 3 0 1 1 3-3zm6 0V6a3 3 0 1 1 3 3zm0 6h3a3 3 0 1 1-3 3zm-6 0v3a3 3 0 1 1-3-3z"/>',
};
export function glyph(name) {
  const el = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  for (const [key, value] of Object.entries({
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "1.7",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
  }))
    el.setAttribute(key, value);
  el.innerHTML = shapes[name] || "";
  return el;
}
