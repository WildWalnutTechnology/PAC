import type { FileEntry } from "@t3tools/pac-contracts";
import { createStore } from "zustand";

import {
  type ConflictChoice,
  EMPTY_UPLOADS,
  isFinished,
  type UploadAction,
  type UploadQueueState,
  uploadsReducer,
} from "./uploadQueue.logic";

export interface PendingConflict {
  readonly itemId: string;
  readonly name: string;
  readonly existing: FileEntry | undefined;
  readonly remaining: number;
  readonly resolve: (choice: ConflictChoice, forAll: boolean) => void;
}

interface UploadStore {
  readonly queue: UploadQueueState;
  readonly conflict: PendingConflict | null;
  readonly dispatch: (action: UploadAction) => void;
}

const MAX_PARALLEL = 3;

// A pending name conflict and its "for all" answer belong only to the destination computer.
export class UploadSession {
  readonly store = createStore<UploadStore>((set) => ({
    queue: EMPTY_UPLOADS,
    conflict: null,
    dispatch: (action) => set((state) => ({ queue: uploadsReducer(state.queue, action) })),
  }));
  private readonly waiting: Array<() => Promise<void>> = [];
  private running = 0;
  private conflictTail: Promise<unknown> = Promise.resolve();

  enqueue(job: () => Promise<void>): void {
    if (this.running >= MAX_PARALLEL) {
      this.waiting.push(job);
      return;
    }
    this.running += 1;
    void job().finally(() => {
      this.running -= 1;
      const next = this.waiting.shift();
      if (next) this.enqueue(next);
    });
  }

  askConflict(
    itemId: string,
    name: string,
    existing: FileEntry | undefined,
  ): Promise<ConflictChoice> {
    const { dispatch } = this.store.getState();
    const ask = (): Promise<ConflictChoice> => {
      const preset = this.store.getState().queue.conflictChoiceForAll;
      if (preset !== null) return Promise.resolve(preset);
      return new Promise<ConflictChoice>((resolve) => {
        const remaining = this.store
          .getState()
          .queue.items.filter((other) => other.id !== itemId && !isFinished(other)).length;
        this.store.setState({
          conflict: {
            itemId,
            name,
            existing,
            remaining,
            resolve: (choice, forAll) => {
              if (forAll) dispatch({ type: "choose-for-all", choice });
              this.store.setState({ conflict: null });
              dispatch({ type: "status", id: itemId, status: "uploading" });
              resolve(choice);
            },
          },
        });
      });
    };
    const answer = this.conflictTail.then(ask);
    this.conflictTail = answer.catch(() => undefined);
    return answer;
  }
}

const sessions = new Map<string | null, UploadSession>();

export function uploadsFor(environmentId: string | null): UploadSession {
  let session = sessions.get(environmentId);
  if (!session) {
    session = new UploadSession();
    sessions.set(environmentId, session);
  }
  return session;
}
