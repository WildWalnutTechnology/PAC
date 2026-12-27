import { useAtomMount } from "@effect/atom-react";
import { threadFamilies } from "~/state/threads";
import type { PacSidebarThread } from "./workspaceSidebar.logic";
import { useGT } from "gt-react";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { observeResize } from "~/lib/observeResize";
import "./agentStrip.css";

// The initial shell can omit finished agents. Share the existing read only while the root is listed.
export function WorkspaceThreadFamily({ root }: { readonly root: PacSidebarThread }) {
  useAtomMount(
    threadFamilies.mountAtom(root.environmentId, root.lineage?.rootThreadId ?? root.id, "pac-work"),
  );
  return null;
}

export function AgentStrip({
  children,
  activeKey,
}: {
  children: ReactNode;
  activeKey?: string | null;
}) {
  const gt = useGT();
  const strip = useRef<HTMLDivElement>(null);
  const rail = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  const measure = useStableCallback(() => {
    const el = strip.current;
    if (!el) return;
    const left = el.scrollLeft > 1,
      right = el.scrollWidth - el.clientWidth - el.scrollLeft > 1;
    setEdges((old) => (old.left === left && old.right === right ? old : { left, right }));
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Show the paging controls only while the actual task list overflows.
  useLayoutEffect(() => {
    const el = strip.current!;
    measure();
    const resize = observeResize([rail.current!, el], measure);
    const changes = new MutationObserver(measure);
    changes.observe(el, { childList: true, subtree: true, characterData: true });
    return () => {
      resize();
      changes.disconnect();
    };
  }, [measure]);
  function move(direction: number) {
    const el = strip.current!;
    const box = el.getBoundingClientRect();
    const buttons = Array.from(el.querySelectorAll("button"));
    if (direction < 0) buttons.reverse();
    const item = buttons.find((button) =>
      direction > 0
        ? button.getBoundingClientRect().right > box.right + 1
        : button.getBoundingClientRect().left < box.left - 1,
    );
    if (!item) return;
    const rect = item.getBoundingClientRect();
    el.scrollBy({
      left: direction > 0 ? rect.left - box.left : rect.right - box.right,
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    });
  }
  const controls = edges.left || edges.right;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep keyboard navigation inside the horizontal viewport without moving the sidebar.
  useLayoutEffect(() => {
    const el = strip.current;
    if (!el || !activeKey || !controls) return;
    const active = el.querySelector<HTMLElement>('[aria-current="page"]');
    if (!active) return;
    const box = el.getBoundingClientRect();
    const rect = active.getBoundingClientRect();
    if (rect.left < box.left) el.scrollLeft += rect.left - box.left;
    else if (rect.right > box.right) el.scrollLeft += rect.right - box.right;
  }, [activeKey, controls]);
  return (
    <div data-work-rail="" ref={rail}>
      {controls && (
        <button
          type="button"
          aria-label={gt`Previous subtask`}
          disabled={!edges.left}
          onClick={() => move(-1)}
        >
          <ChevronLeftIcon size={14} />
        </button>
      )}
      <div
        data-work-agents=""
        className="flex min-w-0 gap-1 overflow-x-auto [scrollbar-width:none]"
        ref={strip}
        onScroll={measure}
        onKeyDown={(e) => {
          if (!(e.target instanceof HTMLButtonElement) || e.altKey || e.metaKey || e.ctrlKey)
            return;
          const el = e.currentTarget;
          const target = (
            {
              ArrowLeft: e.target.previousElementSibling,
              ArrowRight: e.target.nextElementSibling,
              Home: el.firstElementChild,
              End: el.lastElementChild,
            } as Record<string, Element | null>
          )[e.key];
          if (target instanceof HTMLButtonElement) {
            e.preventDefault();
            target.focus();
          }
        }}
      >
        {children}
      </div>
      {controls && (
        <button
          type="button"
          aria-label={gt`Next subtask`}
          disabled={!edges.right}
          onClick={() => move(1)}
        >
          <ChevronRightIcon size={14} />
        </button>
      )}
    </div>
  );
}
