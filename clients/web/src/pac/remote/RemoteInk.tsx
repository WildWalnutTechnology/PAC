import { useGT } from "gt-react";
import { useRef, useState } from "react";

interface Stroke {
  id: number;
  color: string;
  points: string;
}

/** Keep annotations local and separate from the decoded frame and remote inputs. */
export function RemoteInk({ close }: { readonly close: () => void }) {
  const gt = useGT();
  const [color, setColor] = useState("#ff5757");
  const [strokes, setStrokes] = useState<readonly Stroke[]>([]);
  const sequence = useRef(0);
  const active = useRef<number | null>(null);
  const point = (event: React.PointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return [(event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height]
      .map((v) => Math.round(Math.min(1, Math.max(0, v)) * 10000))
      .join(",");
  };
  return (
    <>
      <svg
        data-pac-remote-ink=""
        role="img"
        aria-label={gt`Local annotations`}
        viewBox="0 0 10000 10000"
        preserveAspectRatio="none"
        className="absolute inset-0 size-full touch-none cursor-crosshair"
        onPointerDown={(event) => {
          if (event.button !== 0 || active.current !== null) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          active.current = event.pointerId;
          const start = point(event);
          const id = ++sequence.current;
          setStrokes((prev) => [...prev.slice(-99), { id, color, points: start + " " + start }]);
        }}
        onPointerMove={(event) => {
          if (active.current !== event.pointerId) return;
          const next = point(event);
          setStrokes((prev) => {
            const last = prev.at(-1);
            if (!last || last.points.length > 60000) return prev;
            return [...prev.slice(0, -1), { ...last, points: last.points + " " + next }];
          });
        }}
        onLostPointerCapture={(event) => {
          if (event.pointerId === active.current) active.current = null;
        }}
      >
        {strokes.map((s) => (
          <polyline
            key={s.id}
            points={s.points}
            fill="none"
            stroke={s.color}
            strokeWidth="4"
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        ))}
      </svg>
      <div className="pointer-events-none absolute inset-0">
        <div
          role="toolbar"
          aria-label={gt`Local annotations`}
          className="pointer-events-auto sticky left-2 top-2 flex w-fit max-w-full flex-wrap items-center gap-2 rounded-full bg-background px-3 py-1 text-sm text-foreground shadow-lg [&_button]:min-h-8 [&_button]:px-1 [&_button]:disabled:opacity-40"
        >
          <input
            type="color"
            aria-label={gt`Pen color`}
            className="size-8"
            value={color}
            onChange={(event) => setColor(event.currentTarget.value)}
          />
          <button
            type="button"
            disabled={!strokes.length}
            onClick={() => setStrokes((prev) => prev.slice(0, -1))}
          >{gt`Undo`}</button>
          <button
            type="button"
            disabled={!strokes.length}
            onClick={() => setStrokes([])}
          >{gt`Clear`}</button>
          <button type="button" onClick={close}>{gt`Done`}</button>
        </div>
      </div>
    </>
  );
}
