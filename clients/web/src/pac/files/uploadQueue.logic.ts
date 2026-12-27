/** The upload panel's state (正在上传 · 2 / 3, 剩余约 8 秒) as a reducer, without React or I/O. */

export type UploadStatus =
  | "hashing"
  | "waiting"
  | "uploading"
  | "conflict"
  | "done"
  | "skipped"
  | "failed"
  | "cancelled";

/** 同名文件: what the user picks in the conflict dialog. */
export type ConflictChoice = "keep-both" | "replace" | "skip";

export interface UploadItem {
  readonly id: string;
  readonly name: string;
  readonly size: number;
  /** Home-relative target path. */
  readonly targetPath: string;
  /** Bytes the computer has acknowledged or is receiving. */
  readonly loaded: number;
  readonly status: UploadStatus;
  /** Where it landed (differs from targetPath after "keep both"). */
  readonly resultPath?: string;
  readonly error?: string;
}

export interface UploadQueueState {
  readonly items: ReadonlyArray<UploadItem>;
  /** A choice the user made "for all" in this batch; later conflicts use it without asking. */
  readonly conflictChoiceForAll: ConflictChoice | null;
  /** When the current batch started (ms), for the time estimate. */
  readonly startedAt: number | null;
}

export const EMPTY_UPLOADS: UploadQueueState = {
  items: [],
  conflictChoiceForAll: null,
  startedAt: null,
};

export type UploadAction =
  | {
      readonly type: "add";
      readonly items: ReadonlyArray<Pick<UploadItem, "id" | "name" | "size" | "targetPath">>;
      readonly now: number;
    }
  | { readonly type: "progress"; readonly id: string; readonly loaded: number }
  | {
      readonly type: "status";
      readonly id: string;
      readonly status: UploadStatus;
      readonly resultPath?: string;
      readonly error?: string;
    }
  | { readonly type: "choose-for-all"; readonly choice: ConflictChoice }
  | { readonly type: "clear-finished" };

const FINISHED: ReadonlySet<UploadStatus> = new Set(["done", "skipped", "failed", "cancelled"]);
export const isFinished = (item: UploadItem) => FINISHED.has(item.status);

export function uploadsReducer(state: UploadQueueState, action: UploadAction): UploadQueueState {
  switch (action.type) {
    case "add": {
      const idle = state.items.every(isFinished);
      const fresh = action.items.map(({ id, name, size, targetPath }): UploadItem => ({
        id,
        name,
        size,
        targetPath,
        loaded: 0,
        status: "waiting",
      }));
      return {
        items: [...(idle ? [] : state.items), ...fresh],
        // A new batch forgets the last batch's "for all" choice.
        conflictChoiceForAll: idle ? null : state.conflictChoiceForAll,
        startedAt: idle ? action.now : state.startedAt,
      };
    }
    case "progress":
      return {
        ...state,
        items: state.items.map((item) =>
          item.id === action.id
            ? { ...item, loaded: Math.min(item.size, Math.max(0, action.loaded)) }
            : item,
        ),
      };
    case "status":
      return {
        ...state,
        items: state.items.map((item) =>
          item.id === action.id
            ? {
                ...item,
                status: action.status,
                ...(action.status === "done" ? { loaded: item.size } : {}),
                ...(action.resultPath ? { resultPath: action.resultPath } : {}),
                ...(action.error ? { error: action.error } : {}),
              }
            : item,
        ),
      };
    case "choose-for-all":
      return { ...state, conflictChoiceForAll: action.choice };
    case "clear-finished": {
      const items = state.items.filter((item) => !isFinished(item));
      return items.length === state.items.length
        ? state
        : {
            items,
            conflictChoiceForAll: items.length === 0 ? null : state.conflictChoiceForAll,
            startedAt: items.length === 0 ? null : state.startedAt,
          };
    }
  }
}

export interface UploadSummary {
  readonly total: number;
  /** Items no longer moving (done, skipped, failed, cancelled). */
  readonly finished: number;
  readonly failed: number;
  readonly active: boolean;
  /** Bytes per second: the recent rate when given, else the batch's average; null until it can tell. */
  readonly bytesPerSecond: number | null;
  /** Rough seconds left at that rate; null until it can tell or while nothing moves. */
  readonly secondsLeft: number | null;
}

export function summarize(
  state: UploadQueueState,
  now: number,
  recentRate: number | null = null,
): UploadSummary {
  const total = state.items.length;
  const finished = state.items.filter(isFinished).length;
  const failed = state.items.filter((item) => item.status === "failed").length;
  const moving = state.items.filter((item) => !isFinished(item));
  const sent = sentBytes(state);
  const left = moving.reduce((sum, item) => sum + (item.size - item.loaded), 0);
  const elapsed = state.startedAt === null ? 0 : (now - state.startedAt) / 1000;
  const average = elapsed > 0.5 && sent > 0 ? sent / elapsed : null;
  const rate = recentRate ?? average;
  return {
    total,
    finished,
    failed,
    active: moving.length > 0,
    bytesPerSecond: moving.length === 0 ? null : rate,
    secondsLeft:
      moving.length === 0
        ? 0
        : rate !== null && rate > 0
          ? Math.max(1, Math.ceil(left / rate))
          : null,
  };
}

/** Bytes of the batch already sent, finished files included. */
export const sentBytes = (state: UploadQueueState) =>
  state.items.reduce((sum, item) => sum + item.loaded, 0);

/** One reading of the batch's sent bytes, taken once a second for the upload speed. */
export interface RateSample {
  readonly at: number;
  readonly sent: number;
}

/** The speed shown is the average over the last few seconds, so it follows the network. */
export const RATE_WINDOW_MS = 5000;

/** Adds a reading and drops the ones older than the window; a smaller count (a new batch) starts over. */
export function addRateSample(
  samples: ReadonlyArray<RateSample>,
  sample: RateSample,
): ReadonlyArray<RateSample> {
  const last = samples.at(-1);
  if (last !== undefined && sample.sent < last.sent) return [sample];
  return [...samples.filter((kept) => sample.at - kept.at <= RATE_WINDOW_MS), sample];
}

/** Bytes per second across the readings; null until they span at least a second. */
export function recentRate(samples: ReadonlyArray<RateSample>): number | null {
  const first = samples[0];
  const last = samples.at(-1);
  if (first === undefined || last === undefined) return null;
  const seconds = (last.at - first.at) / 1000;
  return seconds >= 1 ? (last.sent - first.sent) / seconds : null;
}

/** 0–100 for one row. */
export const percentOf = (item: UploadItem) =>
  item.size === 0
    ? item.status === "done"
      ? 100
      : 0
    : Math.min(100, Math.floor((item.loaded / item.size) * 100));
