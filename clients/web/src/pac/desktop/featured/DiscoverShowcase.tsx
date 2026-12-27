import type { CatalogApp } from "@t3tools/pac-contracts";
import { T, useGT } from "gt-react";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { Children, type ReactNode, useLayoutEffect, useRef, useState } from "react";

import { observeResize } from "~/lib/observeResize";
import { DesktopGlyph } from "../glyphs";
import welcome from "./discover-welcome.webp";
import { DiscoverDemos } from "./DiscoverDemos";
import { CreateAppBanner } from "./CreateAppBanner";
import board from "./discover-board.webp";
import docs from "./discover-docs.webp";
import slides from "./discover-slides.webp";
import "./discoverShowcase.css";

function Shelf({ label, children }: { label: string; children: ReactNode }) {
  const gt = useGT();
  const count = Children.count(children);
  const track = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: true, end: true });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- track native scroll limits as the panel or catalog changes
  useLayoutEffect(() => {
    const el = track.current!;
    function measure() {
      const start = count < 2 || el.scrollLeft <= 1;
      const end = count < 2 || el.scrollWidth - el.clientWidth - el.scrollLeft <= 1;
      setEdges((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
    }
    const unsubscribe = observeResize(el, measure);
    el.addEventListener("scroll", measure);
    measure();
    return () => {
      unsubscribe();
      el.removeEventListener("scroll", measure);
    };
  }, [count]);

  function move(direction: number) {
    const el = track.current!;
    const first = el.children[0];
    const second = el.children[1];
    if (!first || !second) return;
    const stride = second.getBoundingClientRect().left - first.getBoundingClientRect().left;
    el.scrollBy({ left: direction * stride });
  }

  return (
    <div data-pac-shelf="">
      <div data-pac-track="" ref={track} role="region" aria-label={label} tabIndex={0}>
        {children}
      </div>
      <button
        type="button"
        data-pac-step="back"
        disabled={edges.start}
        aria-label={gt`Previous card`}
        onClick={() => move(-1)}
      >
        <ChevronLeftIcon size={18} />
      </button>
      <button
        type="button"
        data-pac-step="forward"
        disabled={edges.end}
        aria-label={gt`Next card`}
        onClick={() => move(1)}
      >
        <ChevronRightIcon size={18} />
      </button>
    </div>
  );
}

export function DiscoverWelcome() {
  const gt = useGT();
  return (
    <section data-pac-welcome="" aria-label={gt`Discover PAC`}>
      <article data-pac-story="welcome">
        <img src={welcome} alt="" draggable={false} />
        <div>
          <h2>
            <T>
              Welcome to <strong>PAC App</strong>
            </T>
          </h2>
          <p>{gt`Use apps directly in your workspace`}</p>
        </div>
      </article>
    </section>
  );
}

export function DiscoverStories({ onCreate, opening }: { onCreate: () => void; opening: boolean }) {
  return (
    <>
      <DiscoverDemos />
      <CreateAppBanner onCreate={onCreate} opening={opening} />
    </>
  );
}

const picks = [
  { id: "pac.board", image: board },
  { id: "pac.docs", image: docs },
  { id: "pac.slides", image: slides },
] as const;

export function DiscoverApps({
  apps,
  selectedId,
  onSelect,
  action,
  fallback,
}: {
  apps: readonly CatalogApp[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  action: (app: CatalogApp) => ReactNode;
  fallback: ReactNode;
}) {
  const gt = useGT();
  const captions = {
    "pac.board": gt`Turn scattered ideas into a flowchart with your Agent.`,
    "pac.docs": gt`Turn meeting notes into a document your team can share.`,
    "pac.slides": gt`Build a presentation from an outline, one slide at a time.`,
  };
  const cards = picks.flatMap((pick) => {
    const entry = apps.find((app) => app.id === pick.id);
    return entry ? [{ ...pick, entry }] : [];
  });
  if (!cards.length) return fallback;
  const title = gt`Featured apps`;
  return (
    <section>
      <h3 className="mb-3 text-lg font-semibold text-foreground">{title}</h3>
      <Shelf label={title}>
        {cards.map(({ id, image, entry }) => (
          <article key={id} data-pac-pick={id}>
            <img src={image} alt="" draggable={false} />
            <p>{captions[id]}</p>
            <div data-pac-pick-row="">
              <button
                type="button"
                aria-pressed={selectedId === id}
                onClick={() => onSelect(selectedId === id ? null : id)}
              >
                <DesktopGlyph kind="app" appId={entry.id} icon={entry.icon} size={36} />
                <span>{entry.title}</span>
              </button>
              <div>{action(entry)}</div>
            </div>
          </article>
        ))}
      </Shelf>
    </section>
  );
}
