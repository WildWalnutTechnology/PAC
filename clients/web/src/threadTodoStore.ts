import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "./lib/storage";

/**
 * Threads the user marked as to-do from the thread menu. A personal reminder, so it stays on this
 * device instead of going through the server. Keyed by `scopedThreadKey`.
 */
interface ThreadTodoStoreState {
  readonly todoThreadKeys: Readonly<Record<string, true>>;
  readonly setTodo: (threadKey: string, todo: boolean) => void;
}

export const useThreadTodoStore = create<ThreadTodoStoreState>()(
  persist(
    (set) => ({
      todoThreadKeys: {},
      setTodo: (threadKey, todo) =>
        set((state) => {
          if (todo === (state.todoThreadKeys[threadKey] === true)) return state;
          const next = { ...state.todoThreadKeys };
          if (todo) next[threadKey] = true;
          else delete next[threadKey];
          return { todoThreadKeys: next };
        }),
    }),
    {
      name: "pac:thread-todos:v1",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      version: 1,
      partialize: (state) => ({ todoThreadKeys: state.todoThreadKeys }),
      merge: (persisted, current) => {
        const keys = (persisted as { todoThreadKeys?: unknown } | null)?.todoThreadKeys;
        const todoThreadKeys: Record<string, true> = {};
        if (keys && typeof keys === "object") {
          for (const [key, value] of Object.entries(keys)) {
            if (value === true) todoThreadKeys[key] = true;
          }
        }
        return { ...current, todoThreadKeys };
      },
    },
  ),
);

export function readThreadTodo(threadKey: string): boolean {
  return useThreadTodoStore.getState().todoThreadKeys[threadKey] === true;
}

export function useThreadTodo(threadKey: string): boolean {
  return useThreadTodoStore((state) => state.todoThreadKeys[threadKey] === true);
}
