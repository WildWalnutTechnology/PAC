import { mergeElements } from "../shared/ops.js";

// Older clients saved the mode string. Plait needs a draftable theme object even for zooming.
export function boardTheme(theme) {
  const mode = typeof theme === "string" ? theme : theme?.themeColorMode;
  if (!["default", "colorful", "soft", "retro", "dark", "starry"].includes(mode)) return undefined;
  return typeof theme === "string" ? { themeColorMode: mode } : theme;
}

/**
 * Own one draft per open board. Drawnix may change its objects in place, and the
 * save timer is often created before React has rendered the new value. Take a
 * snapshot at the change event, and only acknowledge the exact snapshot sent.
 */
export function createBoardDraft(initial, { save, load, onSaved, onError, onConflict = undefined, delay = 500 }) {
  const { id } = initial;
  let version = initial.version;
  const serialize = (children, theme) => JSON.stringify({ children, theme: boardTheme(theme) });
  let base = serialize(initial.children ?? [], initial.theme);
  let current = base;
  let pending = null;
  let timer;
  let disposed = false;

  const schedule = (ms) => {
    clearTimeout(timer);
    if (!disposed && current !== base && !pending) {
      timer = setTimeout(() => { void flush().catch(onError); }, ms);
    }
  };

  async function drain() {
    while (!disposed && current !== base) {
      const sent = current;
      const mine = JSON.parse(sent);
      let saved;
      let committed = mine;
      let expected = version;
      let previous = base;
      let drafts;
      // Several open tabs can win successive writes. Retry from the original
      // delta so a short-lived remote change can't be mistaken for our edit.
      for (let conflicts = 0; ; conflicts++) {
        try {
          saved = await save(id, expected, committed.children, committed.theme, previous);
          break;
        } catch (error) {
          if (error?.status !== 409 || disposed || conflicts >= 4) throw error;
          const latest = await load(id);
          if (disposed) return;
          if (latest.version <= expected) throw error;
          const start = JSON.parse(base);
          // Only the final, acknowledged retry can produce recovery entries.
          drafts = onConflict ? [] : undefined;
          committed = {
            children: mergeElements(start.children, mine.children, latest.children ?? [], drafts),
            theme: JSON.stringify(start.theme) === JSON.stringify(mine.theme) ? boardTheme(latest.theme) : mine.theme,
          };
          expected = latest.version;
          previous = serialize(latest.children, latest.theme);
        }
      }
      if (disposed) return;
      version = saved.version;
      base = serialize(committed.children, committed.theme);
      // Rebase edits made during a conflict on the actual merged snapshot. An
      // ordinary save never replaces the live Plait objects or resets the viewport.
      let replacement;
      if (base !== sent) {
        const newer = JSON.parse(current);
        replacement = current === sent ? committed : {
          children: mergeElements(mine.children, newer.children, committed.children, drafts),
          theme: JSON.stringify(mine.theme) === JSON.stringify(newer.theme) ? committed.theme : newer.theme,
        };
        current = serialize(replacement.children, replacement.theme);
      }
      onSaved(saved, replacement);
      if (drafts?.length) onConflict(drafts);
    }
  }

  function flush() {
    clearTimeout(timer);
    if (pending) return pending;
    if (disposed || current === base) return Promise.resolve();
    pending = drain().finally(() => {
      pending = null;
      // Retain unsent changes on a network error and try again, with a delay.
      schedule(Math.max(3000, delay));
    });
    return pending;
  }

  return {
    id,
    get version() { return version; },
    get dirty() { return !!pending || current !== base; },
    update(children, theme) {
      if (disposed) return;
      const next = serialize(children, theme);
      if (next === current) return;
      current = next;
      schedule(delay);
    },
    flush,
    dispose() {
      disposed = true;
      clearTimeout(timer);
    },
  };
}
