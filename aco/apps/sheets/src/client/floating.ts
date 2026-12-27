// 浮动对象坐标以未缩放的工作表像素表示，和保存、打印、XLSX 的单位一致。
export type Box = { x: number; y: number; w: number; h: number };

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(n, hi));
const endX = (b: Box) => b.x + b.w;
const endY = (b: Box) => b.y + b.h;

export function placeChart(view: Box, region: Box, objects: Box[]): Box {
  const left = view.x + 10, top = view.y + 8;
  const right = endX(view) - 12, bottom = endY(view) - 12;
  const w = clamp(Math.floor(right - left), 160, 480);
  const h = clamp(Math.floor(Math.min(bottom - top, Math.max(200, w * 0.625))), 120, 300);
  const x = clamp(region.x, left, right - w);
  const y = clamp(region.y, top, bottom - h);
  const beside = endX(region) + 16;
  const below = endY(region) + 12;
  const choices = [
    { x: beside, y, w: Math.min(w, right - beside), h },
    { x, y: below, w, h: Math.min(h, bottom - below) },
    { x: Math.max(left, region.x - 16 - w), y, w: Math.min(w, region.x - 16 - left), h },
    { x, y: Math.max(top, region.y - 12 - h), w, h: Math.min(h, region.y - 12 - top) },
  ];
  const overlap = (a: Box, b: Box) => Math.max(0, Math.min(endX(a), endX(b)) - Math.max(a.x, b.x))
    * Math.max(0, Math.min(endY(a), endY(b)) - Math.max(a.y, b.y));
  let best: Box | undefined;
  let score = 0;
  for (const box of choices) {
    if (box.w < Math.min(312, w) || box.h < Math.min(182, h)) continue;
    const area = box.w * box.h - objects.reduce((n, other) => n + overlap(box, other), 0);
    if (area > score) {
      best = box;
      score = area;
    }
  }
  if (best) return best;
  // 小屏或数据铺满可视区时优先显示整张图，多次插入让出已有图表的标题与控制柄。
  const fallback = { x: clamp(beside, left, right - w), y, w, h };
  for (const other of objects) {
    if (Math.abs(other.x - fallback.x) > 18 || Math.abs(other.y - fallback.y) > 18) continue;
    fallback.x = clamp(fallback.x - 24, left, right - w);
    fallback.y = clamp(fallback.y + 32, top, bottom - h);
  }
  return fallback;
}

export function dragObject(start: Box, handle: string, dx: number, dy: number, image: boolean): Box {
  if (!handle) return { ...start, x: Math.max(0, start.x + dx), y: Math.max(0, start.y + dy) };
  const west = handle.includes("w"), north = handle.includes("n");
  const minW = Math.min(start.w, image ? 24 : 160);
  const minH = Math.min(start.h, image ? 24 : 120);
  const maxW = west ? Math.min(endX(start), 32768) : 32768;
  const maxH = north ? Math.min(endY(start), 32768) : 32768;
  let w = start.w + (west ? -dx : handle.includes("e") ? dx : 0);
  let h = start.h + (north ? -dy : handle.includes("s") ? dy : 0);
  if (image && handle.length === 2 && start.w > 0 && start.h > 0) {
    const ratio = Math.abs(dx) > Math.abs(dy) ? w / start.w : h / start.h;
    const k = clamp(ratio, Math.max(minW / start.w, minH / start.h), Math.min(maxW / start.w, maxH / start.h));
    w = clamp(start.w * k, minW, maxW);
    h = clamp(start.h * k, minH, maxH);
  } else {
    w = clamp(w, minW, maxW);
    h = clamp(h, minH, maxH);
  }
  return { x: west ? endX(start) - w : start.x, y: north ? endY(start) - h : start.y, w, h };
}
