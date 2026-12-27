import { editableTopics } from "@t3tools/pac-mindmap/tree";
import { isMindRoot, topicText } from "@t3tools/pac-mindmap/edits";

// The SDK reads complete drawings. Hold only a bounded, plain-text projection
// between keystrokes, and never send pictures or a board's full text to search.
export function boardSearch(load, metadata) {
  let cache;
  function index() {
    if (cache) return cache;
    const reading = load().then((boards) => {
      let budget = 16 * 1024 * 1024;
      const entries = boards.filter((board) => board?.id && typeof board.title === "string").map((board) => {
        const topics = [];
        for (const root of Array.isArray(board.children) ? board.children : []) {
          if (!isMindRoot(root)) continue;
          const nodes = editableTopics(root);
          if (!nodes) continue;
          for (const item of nodes.values()) {
            const title = topicText(item);
            const description = item.pacNote?.description;
            const text = description ? title + "\n" + description : title;
            budget -= 128 + 2 * (item.id.length + text.length);
            topics.push({ rootId: root.id, topicId: item.id, text });
          }
        }
        return { board: metadata(board), topics };
      });
      if (budget < 0 && cache === reading) cache = undefined;
      return entries;
    }).catch((error) => {
      if (cache === reading) cache = undefined;
      throw error;
    });
    cache = reading;
    return reading;
  }
  return {
    invalidate() { cache = undefined; },
    async search(query) {
      const q = query.toLowerCase();
      const results = [];
      for (const { board, topics } of await index()) {
        // Preserve the normal open behavior when the board title is a match.
        if (board.title.toLowerCase().includes(q)) {
          results.push(board);
          continue;
        }
        for (const { rootId, topicId, text } of topics) {
          const at = text.toLowerCase().indexOf(q);
          if (at < 0) continue;
          const start = Math.max(0, at - 14);
          const snippet = (start ? "…" : "") + text.slice(start, at + Math.min(q.length, 80) + 24).replace(/\s+/g, " ");
          results.push({ ...board, match: { rootId, topicId, snippet } });
          break;
        }
      }
      return results;
    },
  };
}
