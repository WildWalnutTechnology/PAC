import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  pointerWithin,
  useSensor,
  useSensors,
  type CollisionDetection,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  rectSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useGT } from "gt-react";
import { GripHorizontalIcon, MinusIcon } from "lucide-react";
import type { ReactNode } from "react";
import { pacHaptic } from "../shell/pacPhone";
import type { TodayWidget } from "./phoneHomeLayout";

export interface TodayItem {
  id: TodayWidget;
  title: string;
  content: ReactNode;
  compact: boolean;
  remove: () => void;
}

// The handle is at the corner. Aim with the finger, not the center of a tall card.
const hitTest: CollisionDetection = (args) => {
  const hit = pointerWithin(args);
  return hit.length ? hit : closestCenter(args);
};

function TodayTile({
  item,
  editing,
  paired,
}: {
  item: TodayItem;
  editing: boolean;
  paired: boolean;
}) {
  const gt = useGT();
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: item.id, disabled: !editing });
  const label = gt`Move ${{ name: item.title }}`;
  return (
    <div
      ref={setNodeRef}
      data-today-tile=""
      data-today-key={item.id}
      data-paired={paired}
      data-dragging={isDragging || undefined}
      style={{ transform: CSS.Translate.toString(transform), transition }}
    >
      <div inert={editing}>{item.content}</div>
      {editing && (
        <>
          <button
            type="button"
            data-today-minus=""
            aria-label={gt`Remove ${{ name: item.title }}`}
            onClick={item.remove}
          >
            <MinusIcon size={18} />
          </button>
          <button
            type="button"
            ref={setActivatorNodeRef}
            {...attributes}
            {...listeners}
            aria-label={label}
            data-today-grip=""
          >
            <GripHorizontalIcon size={19} />
          </button>
        </>
      )}
    </div>
  );
}

export function TodayGrid({
  items,
  editing,
  order,
  onMove,
}: {
  items: TodayItem[];
  editing: boolean;
  order: readonly TodayWidget[];
  onMove: (next: TodayWidget[]) => void;
}) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const paired = new Set<TodayWidget>();
  // Avoid holes, and never backfill a gap with a later tile out of reading order.
  for (let i = 0; i < items.length - 1; i++) {
    const first = items[i];
    const second = items[i + 1];
    if (first?.compact && second?.compact) {
      paired.add(first.id);
      paired.add(second.id);
      i++;
    }
  }
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={hitTest}
      autoScroll={{ canScroll: (node) => node.getAttribute("data-phone-page") === "today" }}
      onDragStart={() => pacHaptic("selection")}
      onDragEnd={({ active, over }) => {
        if (!editing || !over || active.id === over.id) return;
        const from = order.findIndex((id) => id === active.id);
        const to = order.findIndex((id) => id === over.id);
        if (from < 0 || to < 0) return;
        onMove(arrayMove([...order], from, to));
        pacHaptic("light");
      }}
    >
      <SortableContext items={items.map((item) => item.id)} strategy={rectSortingStrategy}>
        <div data-today-grid="">
          {items.map((item) => (
            <TodayTile key={item.id} item={item} editing={editing} paired={paired.has(item.id)} />
          ))}
        </div>
      </SortableContext>
    </DndContext>
  );
}
