import type { CSSProperties } from "react";
import { COL_HEADER_H, ROW_HEADER_W } from "./layout";

export type CellRect = { x: number; y: number; w: number; h: number };

export function cellHelpStyle(rect: CellRect, size: { w: number; h: number }, corner = rect, avoid?: CellRect): CSSProperties | null {
  if (!rect.h || !rect.w || rect.x + rect.w <= ROW_HEADER_W || rect.y + rect.h <= COL_HEADER_H ||
      rect.x >= size.w || rect.y >= size.h || size.w < 48) return null;
  const width = Math.min(244, size.w - 12);
  const left = Math.max(6, Math.min(rect.x, size.w - width - 6));
  const below = rect.y + rect.h + 6;
  const bottom = Math.max(below, corner.y + corner.h + 6);
  const right = Math.max(rect.x + rect.w, corner.x + corner.w) + 8;
  let position: CSSProperties = { left, top: below };
  if (bottom + 112 <= size.h) position.top = bottom;
  else if (right + width + 6 <= size.w) position = { left: right, top: Math.max(4, Math.min(rect.y, size.h - 112)) };
  else if (rect.y > 130) position = { left, bottom: size.h - rect.y + 6 };
  else if (below + 80 > size.h) position = { left, bottom: 4 };
  if (avoid && avoid.w > 0 && avoid.h > 0) {
    const x = Number(position.left), y = position.top == null ? size.h - Number(position.bottom) - 112 : Number(position.top);
    if (avoid.x + avoid.w + 6 > x && avoid.x - 6 < x + width && avoid.y + avoid.h + 6 > y && avoid.y - 6 < y + 112) {
      if (avoid.x - width - 8 >= 6) position.left = avoid.x - width - 8;
      else if (avoid.x + avoid.w + width + 14 <= size.w) position.left = avoid.x + avoid.w + 8;
      else if (avoid.y + avoid.h + 120 <= size.h) position = { left, top: avoid.y + avoid.h + 6 };
      else if (Math.min(avoid.y, rect.y) > 118) position = { left, bottom: size.h - Math.min(avoid.y, rect.y) + 6 };
    }
  }
  return { maxWidth: width, ...position };
}
