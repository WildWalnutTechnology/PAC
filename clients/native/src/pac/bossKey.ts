/**
 * The boss key: one system-wide shortcut that hides every PAC window and brings the same ones
 * back. A remote screen asks for it while it is open, so it never outlives the last of them.
 */
interface BossWindow {
  isDestroyed(): boolean;
  isVisible(): boolean;
  isFocused(): boolean;
  hide(): void;
  showInactive(): void;
  focus(): void;
}

interface BossPage {
  readonly id: number;
  once(event: "destroyed", listener: () => void): unknown;
}

interface BossKeyDeps {
  readonly shortcuts: {
    register(accelerator: string, callback: () => void): boolean;
    unregister(accelerator: string): void;
  };
  readonly windows: () => readonly BossWindow[];
  readonly locked: () => boolean;
}

const MODIFIER = "(?:Command|Control|Alt|Shift|Super)";
const KEY =
  "(?:[A-Z0-9]|F(?:[1-9]|1[0-2])|Space|Tab|Backspace|Delete|Insert|Return|Up|Down|Left|Right|Home|End|PageUp|PageDown|[-=\\[\\]\\\\;',./`])";
const ACCELERATOR = new RegExp(`^(?:(?:${MODIFIER}\\+)+${KEY}|F(?:[1-9]|1[0-2]))$`, "u");

export function createBossKey(deps: BossKeyDeps) {
  const wanted = new Map<number, string>();
  const tracked = new WeakSet<BossPage>();
  let registered: string | null = null;
  let hidden: BossWindow[] = [];

  const toggle = () => {
    if (deps.locked()) return;
    if (hidden.length > 0) {
      const back = hidden.filter((window) => !window.isDestroyed());
      hidden = [];
      for (const window of back) window.showInactive();
      back.at(-1)?.focus();
      return;
    }
    const open = deps.windows().filter((window) => !window.isDestroyed() && window.isVisible());
    // The focused window goes last, so it is the one focused again.
    hidden = open.toSorted((a, b) => Number(a.isFocused()) - Number(b.isFocused()));
    for (const window of hidden) window.hide();
  };

  /** The most recently chosen shortcut wins; every screen of this App shares one setting. */
  const apply = (): boolean => {
    const next = [...wanted.values()].at(-1) ?? null;
    if (next === registered) return true;
    if (registered !== null) deps.shortcuts.unregister(registered);
    registered = null;
    if (next === null) {
      // Without a shortcut nothing could bring hidden windows back.
      if (hidden.length > 0) toggle();
      return true;
    }
    try {
      if (!deps.shortcuts.register(next, toggle)) return false;
    } catch {
      return false;
    }
    registered = next;
    return true;
  };

  return {
    set(page: BossPage, accelerator: string | null): boolean {
      if (accelerator !== null && !ACCELERATOR.test(accelerator)) return false;
      wanted.delete(page.id);
      if (accelerator !== null) wanted.set(page.id, accelerator);
      if (!tracked.has(page)) {
        tracked.add(page);
        page.once("destroyed", () => {
          wanted.delete(page.id);
          apply();
        });
      }
      const ok = apply();
      if (!ok) wanted.delete(page.id);
      return ok;
    },
  };
}
