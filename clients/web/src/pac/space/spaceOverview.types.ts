import type { AssetResource, EnvironmentId, TurnTokenUsage } from "@t3tools/contracts";
import type {
  Bot,
  SpaceTeam,
  FileArtifact,
  SpaceActivity,
  SpaceDetail,
} from "@t3tools/pac-contracts";
import type { ProjectItem } from "./companyContent.logic";
import type { WorkEvidence } from "./spaceWorkSummary.logic";
import type {
  PacModelKind,
  PacThreadOrder,
  PacThreadStatus,
} from "../shell/workspaceSidebar.logic";
import type { PacApi } from "../api";
import type { TreeMove } from "./spaceTreeEdits";
import type { WorkSnapshot } from "./spaceWorkTree.logic";

export type SpaceNodeKind =
  | "project"
  | "session"
  | "bot"
  | "computer"
  | "file"
  | "member"
  | "issue"
  | "commit";

export interface SpaceNode {
  readonly id: string;
  readonly kind: SpaceNodeKind;
  readonly label: string;
  readonly detail?: string;
  readonly date?: string;
  readonly status?: string;
  readonly model?: string;
  readonly threadId?: string;
  /** Only sessions listed in Work have a root. History-only nodes remain addressable. */
  readonly sessionRootId?: string;
  readonly archivedSession?: boolean;
  readonly nativeParent?: string;
  readonly sessionType?: string;
  readonly modelKinds?: readonly PacModelKind[];
  readonly threadStatus?: PacThreadStatus;
  readonly pinned?: boolean;
  readonly sessionCreatedAt?: string;
  readonly parentSessionId?: string;
  readonly subagent?: boolean;
  readonly botId?: string;
  readonly path?: string;
  readonly cwd?: string;
  readonly homePath?: string;
  readonly issueNumber?: number;
  readonly hash?: string;
  readonly recordId?: string;
}

export interface SpaceEdge {
  readonly from: string;
  readonly to: string;
  readonly label: string;
}

export interface SpaceEvent {
  readonly id: string;
  readonly date: string;
  readonly title: string;
  readonly actor?: string;
  readonly runId?: string;
  readonly messageId?: string;
  readonly requests?: readonly string[];
  /** Recorded at the time of this result. A session's current model is not history. */
  readonly model?: string;
  readonly screenshot?: Extract<AssetResource, { readonly _tag: "tool-output-image" }>;
  /** Plain text and media suitable for the timeline. detail can contain technical metadata. */
  readonly body?: string;
  readonly output?: FileArtifact;
  readonly createdFileIds?: readonly string[];
  readonly modifiedOnly?: boolean;
  readonly detail?: string;
  readonly nodeIds: readonly string[];
}

export interface WorkTurn extends WorkEvidence {
  readonly replay?: boolean;
  readonly modifiedOnly?: boolean;
  readonly startedAt?: number;
  readonly reportedModel?: string;
  readonly turnTokenUsage?: TurnTokenUsage;
  readonly createdFiles?: readonly { path: string; at: number }[];
  /** Paths in the final reply corroborated by a write or transfer in this turn. */
  readonly deliveredFiles?: readonly string[];
  readonly context?: { usedTokens: number; maxTokens?: number | null | undefined };
  readonly changedPaths?: readonly string[];
  readonly sessionId: string;
  readonly runId: string;
  readonly date: string;
  readonly model: string;
}

export interface SpaceOverview {
  /** Phone Work and the live tree share a local sibling order. The host owns the hierarchy. */
  readonly phoneOrder?: {
    readonly plan: (tree: WorkSnapshot, move: TreeMove) => PacThreadOrder | null;
    readonly current: PacThreadOrder | undefined;
    readonly save: (order: PacThreadOrder | undefined) => void;
  };
  readonly projectItems?: readonly ProjectItem[];
  readonly workTurns?: readonly WorkTurn[];
  readonly bots?: readonly Bot[];
  readonly team?: SpaceTeam | undefined;
  readonly leadState?: "pending" | "unavailable" | "empty" | "assigned";
  readonly retryLead?: () => void;
  readonly canDispatch?: boolean;
  readonly leadId?: string | null | undefined;
  /** Original human messages are available only as context, never board entries. */
  readonly quotes?: readonly SpaceEvent[];
  readonly homeRoot?: string | undefined;
  readonly moreFiles?: boolean;
  readonly refresh?: () => void;
  readonly generation?: number;
  readonly messagePreview?: boolean;
  readonly loading?: boolean;
  readonly timelineLoading?: boolean;
  /** No more initial reads can supply a missing decision on the ruler. */
  readonly entranceReady?: boolean;
  readonly warning?: string;
  readonly nodes: readonly SpaceNode[];
  readonly edges: readonly SpaceEdge[];
  readonly events: readonly SpaceEvent[];
}

/** What the timeline is computed from. Loading flags and actions change without affecting it. */
export type SpaceRecords = Pick<SpaceOverview, "nodes" | "events" | "quotes" | "workTurns"> &
  Partial<Pick<SpaceOverview, "edges">>;

export interface SpaceOverviewInput {
  readonly environmentId: EnvironmentId;
  readonly projectId: string;
  readonly workspace: string;
  readonly name: string;
  readonly computerName: string;
  readonly api: PacApi;
  readonly detail: SpaceDetail | undefined;
  readonly activity: SpaceActivity | undefined;
}
