import { useEffect, useState } from "react";
import { listBoards } from "./api";
import type { BoardMeta } from "./BoardSidebar";

type Results = { query: string; source: BoardMeta[]; items?: BoardMeta[] };

// Keep title filtering instantaneous. The server returns at most one matching
// topic per board, including descendants hidden by folds or local filters.
export function useBoardSearch(boards: BoardMeta[], input: string | null) {
  const query = input?.trim() ?? "";
  const [results, setResults] = useState<Results>();
  useEffect(() => {
    if (!query) {
      setResults(undefined);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      listBoards(query, controller.signal).then((items) => {
        if (!controller.signal.aborted) setResults({ query, source: boards, items });
      }, () => {
        if (!controller.signal.aborted) setResults({ query, source: boards });
      });
    }, 140);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, boards]);
  const match = results?.query === query && results.source === boards ? results : undefined;
  const items = query ? match?.items ?? boards.filter((b) => b.title.toLowerCase().includes(query.toLowerCase())) : boards;
  return { items, pending: !!query && !match, failed: !!match && !match.items };
}
