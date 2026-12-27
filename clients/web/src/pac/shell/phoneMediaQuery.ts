// WebKit checks each live MediaQueryList during rendering. Rows in the same
// document can share a list, including across unmounts, but never a snapshot
// of its matches value. A new document in a pop-out gets its own lists.
const lists = new WeakMap<Document, Map<string, MediaQueryList>>();

export function mediaQueryForWindow(view: Window, query: string): MediaQueryList {
  if (view.__pacFormFactor !== "phone") return view.matchMedia(query);
  let entries = lists.get(view.document);
  if (!entries) {
    entries = new Map();
    lists.set(view.document, entries);
  }
  const previous = entries.get(query);
  if (previous) return previous;
  const next = view.matchMedia(query);
  // Cover the shared breakpoints without retaining arbitrary dynamic queries.
  if (entries.size < 32) entries.set(query, next);
  return next;
}
