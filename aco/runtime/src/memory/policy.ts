import type { EverOSLike } from "./everos.ts";

export interface PacProjectSpaceBinding {
  readonly spaceId: string;
  readonly spaceName: string;
  readonly peer: string;
  readonly memberCount: number;
  readonly role?: "owner" | "editor" | "viewer" | undefined;
}

export interface PacSpaceRecentCommit {
  readonly title: string;
  readonly summary: string;
  readonly authorName: string;
  readonly sourceComputer: string | null;
  readonly files: readonly string[];
  readonly createdAt: string;
}

export interface PacMemoryPolicy {
  enabled(threadId: string): boolean;
  /** 自动整理记忆: distil memories from quiet conversations (only where `enabled`). */
  autoDigest(): boolean;
  profileSummary?(): boolean;
  resetPersonalWindow?(): void;
  dream?(
    activity: {
      idleSince(cutoff: number): Promise<boolean>;
      threads(project: string, peer: string): Promise<readonly string[]>;
    },
    signal: AbortSignal,
    manual?: boolean,
  ): Promise<void>;
  userName?(): string;
  hasPeer?(peer: string): boolean;
  rememberPeer?(peer: string): void;
  /** Space bound to `projectId`, when collaborative Space shared memory applies. */
  spaceForProject?(projectId: string): PacProjectSpaceBinding | undefined;
  /** Recent Space sync commits (Session/Bot analysis summaries) bound to `projectId`. */
  recentSpaceCommits?(projectId: string, limit?: number): ReadonlyArray<PacSpaceRecentCommit>;
  /** EverOS answered its last health check. */
  inferencePaused?(): boolean;
  searchReady(): boolean;
}

let policy: PacMemoryPolicy | undefined;
export const pacMemoryPolicy = () => policy;
export const setPacMemoryPolicy = (next: PacMemoryPolicy | undefined): void => {
  policy = next;
};

let everos: EverOSLike | undefined;
export const pacEverOS = () => everos;
export const setPacEverOS = (next: EverOSLike | undefined): void => {
  everos = next;
};
