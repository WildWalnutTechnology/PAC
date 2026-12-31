import { Component, type DragEvent, type ReactNode, type RefObject } from "react";
import type { FactoryTask } from "./FactoryBoard";

type Point = { left: number; top: number };
type Spot = { card: HTMLElement; lane: HTMLElement; view: DOMRect; rect: DOMRect };
type Props = {
  board: RefObject<HTMLElement | null>;
  sky: RefObject<HTMLElement | null>;
  tasks: readonly FactoryTask[];
  /** Where a person let go of a card. Its flight starts there, not in the old column. */
  dropped: RefObject<({ id: number } & Point) | null>;
  children: ReactNode;
};

const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
const SLIDE = "factory-slide";
const MAX_FLIGHTS = 8;

function measure(board: HTMLElement) {
  const spots = new Map<string, Spot>();
  for (const lane of board.querySelectorAll<HTMLElement>("[data-factory-lane]")) {
    const view = lane.getBoundingClientRect();
    for (const card of lane.querySelectorAll<HTMLElement>("[data-factory-card]"))
      spots.set(card.dataset.factoryCard!, {
        card,
        lane,
        view,
        rect: card.getBoundingClientRect(),
      });
  }
  return spots;
}

// A card scrolled out of its column leaves from, and lands at, the edge of that column.
function edge({ rect, view }: Spot): Point {
  return { left: rect.left, top: Math.max(view.top, Math.min(rect.top, view.bottom - 48)) };
}

/** A look-alike of the card. Its words move into CSS, so the page still holds each title once. */
function copyCard(card: HTMLElement) {
  const copy = card.cloneNode(true) as HTMLElement;
  copy.classList.add("fac-flying");
  copy.removeAttribute("data-factory-card");
  copy.style.width = card.offsetWidth + "px";
  copy.style.height = card.offsetHeight + "px";
  const words = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
  const found: Text[] = [];
  while (words.nextNode()) found.push(words.currentNode as Text);
  for (const word of found) {
    const drawn = document.createElement("span");
    drawn.dataset.text = word.data;
    word.replaceWith(drawn);
  }
  return copy;
}

/** Tilts the card under the pointer. Returns where on the card the person took hold of it. */
export function liftCard({ currentTarget: card, clientX, clientY, dataTransfer }: DragEvent) {
  const rect = card.getBoundingClientRect();
  const grip = { x: clientX - rect.left, y: clientY - rect.top };
  const frame = document.createElement("div");
  frame.className = "fac-lifted";
  frame.append(copyCard(card as HTMLElement));
  card.closest(".fac")!.append(frame);
  dataTransfer.setDragImage(frame, grip.x + 40, grip.y + 40);
  // The browser draws the image when this event ends. The copy is not needed after that.
  setTimeout(() => frame.remove());
  return grip;
}

/** Cards that change column fly there above the board while their neighbours make room. */
export class FactoryMotion extends Component<Props> {
  private flights = new Map<string, { copy: HTMLElement; land: () => void }>();

  override getSnapshotBeforeUpdate(previous: Props) {
    const board = this.props.board.current;
    if (!board || previous.tasks === this.props.tasks || !previous.tasks.length) return null;
    if (document.hidden || matchMedia("(prefers-reduced-motion: reduce)").matches) return null;
    return measure(board);
  }

  override componentDidUpdate(_: Props, __: unknown, before: Map<string, Spot> | null) {
    const { board, sky, dropped } = this.props;
    if (!before || !board.current || !sky.current) return;
    for (const animation of board.current.getAnimations({ subtree: true }))
      if (animation.id === SLIDE) animation.cancel();
    const origin = sky.current.getBoundingClientRect();
    let order = 0;
    for (const [id, to] of measure(board.current)) {
      const from = before.get(id);
      if (!from) {
        to.card.animate(
          { opacity: [0, 1], transform: ["scale(0.96)", "none"] },
          { duration: 200, easing: EASE },
        );
      } else if (from.lane === to.lane) {
        const y = from.rect.top - to.rect.top;
        if (Math.abs(y) > 1)
          to.card.animate(
            { transform: [`translateY(${y}px)`, "none"] },
            { id: SLIDE, duration: 400, easing: EASE },
          );
        this.redirect(id, edge(to).top - origin.top);
      } else if (order < MAX_FLIGHTS) {
        const hand = dropped.current?.id === Number(id) ? dropped.current : null;
        this.fly(id, hand ?? edge(from), to, origin, order++);
      }
    }
    dropped.current = null;
  }

  /** A card that arrives later pushes this one down, so its flight has to end lower. */
  private redirect(id: string, top: number) {
    const copy = this.flights.get(id)?.copy;
    const moved = copy ? top - Number.parseFloat(copy.style.top) : 0;
    if (!copy || Math.abs(moved) < 1) return;
    copy.style.top = top + "px";
    copy.animate(
      { translate: [`0 ${-moved}px`, "0 0"] },
      { duration: 400, easing: EASE, composite: "add" },
    );
  }

  private fly(id: string, start: Point, to: Spot, origin: DOMRect, order: number) {
    this.flights.get(id)?.land();
    const end = edge(to);
    const x = start.left - end.left;
    const y = start.top - end.top;
    const tilt = x > 0 ? -4.5 : 4.5;
    const copy = copyCard(to.card);
    copy.style.left = end.left - origin.left + "px";
    copy.style.top = end.top - origin.top + "px";
    if (to.lane.dataset.factoryLane === "3")
      copy.style.setProperty("--fac-tone", "var(--color-pac-ok)");
    this.props.sky.current?.append(copy);
    const timing = { delay: order * 80, duration: 800, fill: "backwards" } as const;
    const flight = copy.animate(
      [
        { transform: `translate(${x}px, ${y}px)`, easing: "ease-out" },
        {
          offset: 0.2,
          transform: `translate(${x * 0.96}px, ${y - 10}px) rotate(${tilt}deg) scale(1.03)`,
          easing: "cubic-bezier(0.5, 0, 0.2, 1)",
        },
        {
          offset: 0.82,
          transform: `translate(0, -8px) rotate(${tilt * 0.8}deg) scale(1.03)`,
          easing: "ease-in-out",
        },
        { transform: "none" },
      ],
      timing,
    );
    const slot = to.card.animate({ opacity: [0, 0] }, timing);
    const land = () => {
      flight.cancel();
      slot.cancel();
      copy.remove();
      this.flights.delete(id);
    };
    this.flights.set(id, { copy, land });
    flight.onfinish = () => {
      // The tint fades with the copy, over the real card.
      copy.animate(
        { opacity: [1, 0] },
        { duration: 480, easing: "ease-in", fill: "forwards" },
      ).onfinish = land;
    };
  }

  override render() {
    return this.props.children;
  }
}
