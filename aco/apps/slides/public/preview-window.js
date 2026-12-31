// Keep previews only in this open editor. The server renders a PDF page on
// demand, so never queue a whole deck or borrow images from another revision.
export function previewWindow(load, mayPrefetch) {
  const entries = new Map();
  let version, turn;

  function forget(page) {
    entries.get(page)?.controller.abort();
    entries.delete(page);
  }
  function clear() {
    turn = undefined;
    for (const page of entries.keys()) forget(page);
  }
  function fetchPage(page) {
    const pending = entries.get(page);
    if (pending) return pending.blob;
    const controller = new AbortController();
    const entry = { controller };
    entries.set(page, entry);
    entry.blob = load(page, version, controller.signal).then(
      (blob) => {
        // A large image may be shown, but do not retain large neighbors.
        if (blob.size > 2 * 1024 * 1024 && entries.get(page) === entry)
          entries.delete(page);
        return blob;
      },
      (error) => {
        if (entries.get(page) === entry) entries.delete(page);
        throw error;
      },
    );
    return entry.blob;
  }
  async function warm(page, count, token) {
    for (const neighbor of [page + 1, page - 1]) {
      if (turn !== token || !mayPrefetch()) return;
      if (neighbor < 0 || neighbor >= count || entries.has(neighbor)) continue;
      // A failed speculative request must not block a user-initiated retry.
      try { await fetchPage(neighbor); } catch { return; }
    }
  }
  return {
    clear,
    async show(page, revision, count) {
      if (revision !== version) clear();
      version = revision;
      const token = (turn = {});
      for (const index of entries.keys())
        if (Math.abs(index - page) > 1) forget(index);
      const blob = await fetchPage(page);
      if (turn === token && entries.has(page)) void warm(page, count, token);
      return blob;
    },
  };
}
