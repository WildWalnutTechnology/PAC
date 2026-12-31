import { useEffect, useRef } from "react";

import { observeResize } from "~/lib/observeResize";

const CELL_WIDTH = 11;
const CELL_HEIGHT = 17;
const SCRAMBLE_RADIUS = 6;
const GLYPHS = ".:+xX0S8#@";

function cellNoise(column: number, row: number, seed: number) {
  const hash = Math.imul(column + 1, 73856093) ^ Math.imul(row + 1, 19349663) ^ seed;
  return (Math.imul(hash ^ (hash >>> 16), 0x45d9f3b) >>> 0) / 0x100000000;
}

interface Cell {
  column: number;
  row: number;
}

export function PacBootAscii() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Canvas drawing follows the DOM size and pointer.
  useEffect(() => {
    const canvas = canvasRef.current;
    const backdrop = canvas?.parentElement;
    const context = canvas?.getContext("2d");
    if (!canvas || !backdrop || !context) return;

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let columns = 0;
    let rows = 0;
    let fieldHeight = 0;
    let lastWidth = -1;
    let lastHeight = -1;
    let lastRatio = 0;
    let pointer: PointerEvent | null = null;
    let paintedCell: Cell | null = null;
    let frame = 0;

    function drawCells(left: number, top: number, right: number, bottom: number, center?: Cell) {
      if (!context) return;
      left = Math.max(0, left);
      top = Math.max(0, top);
      right = Math.min(columns, right);
      bottom = Math.min(rows, bottom);
      if (left >= right || top >= bottom) return;

      context.clearRect(
        left * CELL_WIDTH,
        top * CELL_HEIGHT,
        (right - left) * CELL_WIDTH,
        (bottom - top) * CELL_HEIGHT,
      );
      for (let row = top; row < bottom; row++) {
        const y = (row + 0.5) * CELL_HEIGHT;
        for (let column = left; column < right; column++) {
          const x = (column + 0.5) / columns;
          const falloff = Math.max(0, 1 - y / fieldHeight);
          const crest = 0.82 + 0.18 * Math.sin(Math.PI * x);
          const intensity = falloff * crest;
          const noise = cellNoise(column, row, 0);
          if (noise > 0.2 + intensity * 0.73) continue;

          let glyph = Math.round(intensity * 7 + cellNoise(column, row, 17) * 2);
          let alpha = (0.28 + noise * 0.26) * intensity;
          if (center) {
            const distance = Math.hypot(column - center.column, row - center.row);
            if (distance < SCRAMBLE_RADIUS) {
              const seed = Math.imul(center.column + 1, 31) + center.row;
              glyph = Math.floor(cellNoise(column, row, seed) * GLYPHS.length);
              alpha += (1 - distance / SCRAMBLE_RADIUS) * intensity * 0.18;
            }
          }
          context.globalAlpha = alpha;
          context.fillText(GLYPHS.charAt(glyph), (column + 0.5) * CELL_WIDTH, y);
        }
      }
    }

    function redrawAround(cell: Cell, scramble: boolean) {
      drawCells(
        cell.column - SCRAMBLE_RADIUS,
        cell.row - SCRAMBLE_RADIUS,
        cell.column + SCRAMBLE_RADIUS + 1,
        cell.row + SCRAMBLE_RADIUS + 1,
        scramble ? cell : undefined,
      );
    }

    const resize = () => {
      const { clientWidth: width, clientHeight: height } = canvas;
      const pixelRatio = Math.min(window.devicePixelRatio, 1.5);
      // ResizeObserver reports the initial size again after the synchronous first paint.
      // Resetting the backing store would clear the canvas and redraw every glyph.
      if (width === lastWidth && height === lastHeight && pixelRatio === lastRatio) return;
      lastWidth = width;
      lastHeight = height;
      lastRatio = pixelRatio;
      canvas.width = Math.round(width * pixelRatio);
      canvas.height = Math.round(height * pixelRatio);
      fieldHeight = height * 0.8;
      columns = Math.ceil(width / CELL_WIDTH);
      rows = Math.ceil(fieldHeight / CELL_HEIGHT);
      context.scale(pixelRatio, pixelRatio);
      context.font = "600 13px Menlo, ui-monospace, monospace";
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillStyle = "#fff";
      paintedCell = null;
      drawCells(0, 0, columns, rows);
      if (pointer) schedulePointer();
    };

    const paintPointer = () => {
      frame = 0;
      let cell: Cell | null = null;
      if (pointer) {
        const rect = canvas.getBoundingClientRect();
        cell = {
          column: Math.floor((pointer.clientX - rect.left) / CELL_WIDTH),
          row: Math.floor((pointer.clientY - rect.top) / CELL_HEIGHT),
        };
      }
      if (cell?.column === paintedCell?.column && cell?.row === paintedCell?.row) return;
      if (paintedCell) redrawAround(paintedCell, false);
      if (cell) redrawAround(cell, true);
      paintedCell = cell;
    };

    const schedulePointer = () => {
      if (!frame) frame = window.requestAnimationFrame(paintPointer);
    };
    const movePointer = (event: PointerEvent) => {
      if (reducedMotion.matches || event.pointerType !== "mouse") return;
      pointer = event;
      schedulePointer();
    };
    const clearPointer = () => {
      pointer = null;
      schedulePointer();
    };

    resize();
    const stopObserving = observeResize(canvas, resize);
    backdrop.addEventListener("pointermove", movePointer);
    backdrop.addEventListener("pointerleave", clearPointer);
    window.addEventListener("blur", clearPointer);
    reducedMotion.addEventListener("change", clearPointer);
    return () => {
      stopObserving();
      window.cancelAnimationFrame(frame);
      backdrop.removeEventListener("pointermove", movePointer);
      backdrop.removeEventListener("pointerleave", clearPointer);
      window.removeEventListener("blur", clearPointer);
      reducedMotion.removeEventListener("change", clearPointer);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden
      data-pac-boot-ascii=""
      className="pointer-events-none absolute inset-0 -z-10 size-full"
    />
  );
}
