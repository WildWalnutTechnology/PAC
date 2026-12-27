import { create } from "zustand";

interface LiveDesktopSource {
  readonly computerKey: string;
  readonly embedded: boolean;
}

/** Only full-size desktop renderers register. The thumbnail can never capture itself. */
export const useLiveDesktops = create<{ nodes: ReadonlyMap<HTMLElement, LiveDesktopSource> }>(
  () => ({
    nodes: new Map(),
  }),
);

export function registerLiveDesktop(node: HTMLElement, computerKey: string, embedded = false) {
  useLiveDesktops.setState(({ nodes }) => ({
    nodes: new Map(nodes).set(node, { computerKey, embedded }),
  }));
  return () =>
    useLiveDesktops.setState(({ nodes }) => {
      const next = new Map(nodes);
      next.delete(node);
      return { nodes: next };
    });
}
