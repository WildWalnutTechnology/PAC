import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import type { Box, Scene } from "./layout.js";

type Point = { x: number; y: number };
type Camera = Point & { zoom: number };
type Gesture = { start: Point; distance: number; camera: Camera };

function middle(points: Map<number, Point>) {
  const [a, b] = [...points.values()];
  return {
    start: b ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } : a,
    distance: b ? Math.hypot(a.x - b.x, a.y - b.y) : 0,
  };
}

function scaleAt(camera: Camera, value: number, point: Point): Camera {
  const zoom = Math.min(4, Math.max(0.05, value));
  const ratio = zoom / camera.zoom;
  return { zoom, x: point.x + (camera.x - point.x) * ratio, y: point.y + (camera.y - point.y) * ratio };
}

export function useStage() {
  const stage = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = stage.current!;
    function measure(width: number, height: number) {
      if (!width || !height) return;
      setSize((old) => old.width === width && old.height === height ? old : { width, height });
    }
    // 在首帧绘制前测量一次，避免打开导图时先闪过最小缩放。
    measure(element.clientWidth, element.clientHeight);
    const observer = new ResizeObserver(([entry]) => measure(entry.contentRect.width, entry.contentRect.height));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { stage, size };
}

export function useViewport(scene: Scene, fullscreen: boolean, { stage, size }: ReturnType<typeof useStage>) {
  const [manual, setManual] = useState<Camera | null>(null);
  const [overview, setOverview] = useState(false);
  const [panning, setPanning] = useState(false);
  const gesture = useRef<Gesture | null>(null);
  const beforeEdit = useRef<Camera | null | undefined>(undefined);
  const pointers = useRef(new Map<number, Point>());
  const available = Math.min((size.width - (scene.compact ? 40 : 60)) / scene.width, (size.height - 48) / scene.height);
  // For a tall tree "fit" can shrink a label down to one or two pixels.
  // Open near the root at reading size and leave the complete overview a click away.
  const reading = !overview && available < .45;
  const scale = reading ? .9 : Math.min(fullscreen ? 1.35 : 1, Math.max(.00001, available));
  const root = scene.boxes[0];
  const offset = (center: number, origin: number, length: number, viewport: number) => {
    const margin = Math.max(0, (viewport - length * scale) / 2 - 32);
    const delta = (center - origin) * scale;
    return -origin * scale - Math.max(-margin, Math.min(margin, delta));
  };
  const camera = manual ?? {
    zoom: scale,
    x: offset(scene.left + scene.width / 2, root.x, root.width, size.width),
    y: offset(scene.top + scene.height / 2, root.y, root.height, size.height),
  };
  const center = { x: size.width / 2, y: size.height / 2 };
  const transform = "translate(" + (center.x + camera.x) + "px," + (center.y + camera.y) + "px) scale(" + camera.zoom + ")";

  function reset() {
    beforeEdit.current = undefined;
    setManual(null);
    setOverview(false);
  }
  function fit() {
    beforeEdit.current = undefined;
    setManual(null);
    setOverview(true);
  }
  useLayoutEffect(reset, [scene.compact]);

  function zoom(value: number) {
    beforeEdit.current = undefined;
    setManual(scaleAt(camera, value, { x: 0, y: 0 }));
  }
  function centerOn(box: Box, resetScale = false) {
    beforeEdit.current = undefined;
    const zoom = resetScale ? 1 : Math.max(.5, camera.zoom);
    setManual({ x: -box.x * zoom, y: -box.y * zoom, zoom });
  }
  // While moving a branch, stop when the last drop target is in reach.
  function scrollBy(dx: number, dy: number) {
    const limit = (delta: number, position: number, start: number, span: number, half: number) => {
      const first = start * camera.zoom + position + half;
      const last = first + span * camera.zoom;
      return delta < 0 ? Math.max(delta, Math.min(0, first - 40)) : Math.min(delta, Math.max(0, last - 2 * half + 40));
    };
    const x = limit(dx, camera.x, scene.left, scene.width, center.x);
    const y = limit(dy, camera.y, scene.top, scene.height, center.y);
    if (x || y) setManual({ ...camera, x: camera.x - x, y: camera.y - y });
  }
  function reveal(box: Box | undefined, editing = false) {
    if (editing && beforeEdit.current === undefined) beforeEdit.current = manual;
    if (!editing && beforeEdit.current !== undefined) {
      setManual(beforeEdit.current);
      beforeEdit.current = undefined;
      return;
    }
    if (!box || !size.width || !size.height) return;
    if (!editing && !manual && !reading) return;
    const editZoom = Math.min(Math.max(1, camera.zoom), (size.width - 24) / box.width, (size.height - 24) / box.height);
    const next = editing && Math.abs(camera.zoom - editZoom) > .001 ? scaleAt(camera, editZoom, { x: 0, y: 0 }) : camera;
    const dx = box.x * next.zoom + next.x;
    const dy = box.y * next.zoom + next.y;
    const extraX = Math.max(0, center.x - box.width * next.zoom / 2 - 38);
    const extraY = Math.max(0, center.y - box.height * next.zoom / 2 - 30);
    const x = next.x + Math.max(-extraX, Math.min(extraX, dx)) - dx;
    const y = next.y + Math.max(-extraY, Math.min(extraY, dy)) - dy;
    if (next !== camera || Math.abs(x - next.x) > .5 || Math.abs(y - next.y) > .5) {
      setManual({ x, y, zoom: next.zoom });
    }
  }

  // 内嵌时普通滚轮继续滚动文档，触控板捏合或 Ctrl/⌘ + 滚轮才在指针位置缩放。
  useLayoutEffect(() => {
    const element = stage.current!;
    const wheel = (event: WheelEvent) => {
      if (!event.metaKey && !event.ctrlKey && (!fullscreen || event.target instanceof HTMLTextAreaElement)) return;
      event.preventDefault();
      beforeEdit.current = undefined;
      const rect = element.getBoundingClientRect();
      const point = { x: event.clientX - rect.left - center.x, y: event.clientY - rect.top - center.y };
      setManual((old) => {
        const view = old ?? camera;
        return event.ctrlKey || event.metaKey
          ? scaleAt(view, view.zoom * Math.exp(-event.deltaY * .008), point)
          : { ...view, x: view.x - event.deltaX, y: view.y - event.deltaY };
      });
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, [fullscreen, center.x, center.y, camera.x, camera.y, camera.zoom]);

  function point(event: PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - rect.left - center.x, y: event.clientY - rect.top - center.y };
  }
  function start(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 && event.button !== 1) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, point(event));
    gesture.current = { ...middle(pointers.current), camera };
    setPanning(true);
  }
  function drag(event: PointerEvent<HTMLDivElement>) {
    const initial = gesture.current;
    if (!initial || !pointers.current.has(event.pointerId)) return;
    pointers.current.set(event.pointerId, point(event));
    const { start, distance } = middle(pointers.current);
    const view = initial.distance > 0
      ? scaleAt(initial.camera, initial.camera.zoom * distance / initial.distance, initial.start)
      : initial.camera;
    const dx = start.x - initial.start.x, dy = start.y - initial.start.y;
    if (dx || dy || distance !== initial.distance) setManual({ ...view, x: view.x + dx, y: view.y + dy });
  }
  function end(event: PointerEvent<HTMLDivElement>) {
    if (!pointers.current.delete(event.pointerId)) return;
    gesture.current = pointers.current.size ? { ...middle(pointers.current), camera } : null;
    if (!gesture.current) setPanning(false);
  }

  return { stage, size, canScroll: !fullscreen && scale >= camera.zoom, transform, camera, panning, zoom, centerOn, scrollBy, reveal, start, drag, end, fit, reset };
}
