import { useState, type DragEvent } from "react";

export function moveRelative<T>(items: readonly T[], source: T, target: T, after: boolean) {
  if (source === target || !items.includes(target)) return [...items];
  const next = items.filter((item) => item !== source);
  next.splice(next.indexOf(target) + Number(after), 0, source);
  return next;
}

export function useOrderedDrag(horizontal = false) {
  const [source, setSource] = useState<{ group: string; key: string } | null>(null);
  const [hint, setHint] = useState<{ key: string; after: boolean } | null>(null);
  const clear = () => {
    setSource(null);
    setHint(null);
  };
  const bind = (
    group: string,
    key: string,
    move: (source: string, after: boolean) => void,
    canDrop = true,
  ) => {
    const accepts = canDrop && source?.group === group && source.key !== key;
    const afterCenter = (event: DragEvent<HTMLElement>) => {
      const rect = event.currentTarget.getBoundingClientRect();
      return horizontal
        ? event.clientX >= rect.left + rect.width / 2
        : event.clientY >= rect.top + rect.height / 2;
    };
    return {
      draggable: true,
      "data-drop-edge":
        accepts && hint?.key === key ? (hint.after ? "after" : "before") : undefined,
      onDragStart(event: DragEvent<HTMLElement>) {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("application/x-pac-order", key);
        setSource({ group, key });
      },
      onDragOver(event: DragEvent<HTMLElement>) {
        if (!accepts) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        const after = afterCenter(event);
        if (hint?.key !== key || hint.after !== after) setHint({ key, after });
      },
      onDragLeave(event: DragEvent<HTMLElement>) {
        if (
          event.relatedTarget instanceof Node &&
          event.currentTarget.contains(event.relatedTarget)
        )
          return;
        setHint((current) => (current?.key === key ? null : current));
      },
      onDrop(event: DragEvent<HTMLElement>) {
        if (!accepts) return;
        event.preventDefault();
        move(source.key, afterCenter(event));
        clear();
      },
      onDragEnd: clear,
    };
  };
  return { bind, clear, source };
}
