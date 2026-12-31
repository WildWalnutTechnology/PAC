import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { VisibleThreadListThread } from "@t3tools/client-runtime/state/thread-list";
import type { OrchestrationV2ThreadProjection, ThreadId } from "@t3tools/contracts";
import type { Bot, FileArtifact, MemoryItem, ProjectAgentState } from "@t3tools/pac-contracts";
import { resolveWorkspaceFilePath, workspaceRelativeFilePath } from "@t3tools/shared/path";
import { DateTime } from "effect";
import type { useGT } from "gt-react";
import { PAC_SPACE_COLLABORATION_ENABLED } from "../spaceFeature";
import { BOT_THREAD_TAG_PREFIX, isBotThread } from "../bots/botProjects.logic";
import {
  orderedProjectGroups,
  sortPacProjectThreads,
  resolvePacThreadModelKinds,
  resolvePacThreadStatus,
  projectListThreads,
  type PacThreadOrder,
  type PacSidebarThread,
} from "../shell/workspaceSidebar.logic";
import type { PacLinkedPlace } from "../workspace/computerLink.logic";
import type {
  SpaceEdge,
  SpaceEvent,
  SpaceNode,
  SpaceOverview,
  SpaceOverviewInput,
} from "./spaceOverview.types";

export type SpaceCheckpoints = Pick<
  OrchestrationV2ThreadProjection,
  "checkpoints" | "checkpointScopes"
>;

/** Thread, latest run, its status, and `updatedAt` unless it is running. */
export type SpaceRevision = readonly [ThreadId, string | null, string | null, string | null];

// A capture can land long after its run settles without a new `updatedAt`. All checkpoints of a run
// are one commit, oldest run first, so one for the latest settled run proves none is outstanding.
// After that only a new run or a rollback changes them, and both change the revision.
function checkpointsSettled([, runId, status]: SpaceRevision, { checkpoints }: SpaceCheckpoints) {
  return (
    runId !== null &&
    (status === "completed" ||
      status === "interrupted" ||
      status === "failed" ||
      status === "cancelled") &&
    checkpoints.some(
      (row) =>
        row.runId === runId &&
        (row.status === "ready" || row.status === "missing" || row.status === "error"),
    )
  );
}

export interface CachedCheckpoints {
  readonly revision: string;
  readonly value: SpaceCheckpoints;
  readonly at: number;
}

/** Only a session whose files are all recorded stays valid past the reuse window. */
export function reusableCheckpoints(
  entry: CachedCheckpoints | undefined,
  row: SpaceRevision,
  reuseAfter: number,
) {
  return entry?.revision === JSON.stringify(row) &&
    (entry.at >= reuseAfter || checkpointsSettled(row, entry.value))
    ? entry.value
    : undefined;
}

// Older ACO hosts return project notes in the same endpoint as EverOS episodes.
interface ProjectNote {
  readonly uri: string;
  readonly scope: string;
  readonly pending?: boolean;
  readonly updatedAt?: string | null;
  readonly lifecycle?: string;
  readonly visibility?: string;
  readonly memoryType?: string;
  readonly hook?: string;
  readonly abstract?: string;
  readonly sourceThreadId?: string | null;
  readonly originThreadId?: string;
  readonly actor?: string;
}

function projectNote(item: MemoryItem | ProjectNote): ProjectNote {
  if (!("kind" in item)) return item;
  return {
    uri: item.uri,
    scope: item.scope,
    updatedAt: item.timestamp,
    sourceThreadId: item.session,
    hook: item.subject,
    abstract: item.summary || item.text,
  };
}

interface OverviewData extends Omit<SpaceOverviewInput, "api"> {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly threadOrder?: PacThreadOrder | undefined;
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly bots: readonly Bot[];
  readonly defaultBots: readonly Bot[];
  readonly artifacts: readonly FileArtifact[];
  readonly memories?: readonly (MemoryItem | ProjectNote)[] | undefined;
  readonly messages?: ProjectAgentState["messages"] | undefined;
  readonly projectFiles?: readonly string[];
  readonly homeRoot?: string | undefined;
  readonly linked: PacLinkedPlace | null;
  readonly changes: ReadonlyMap<string, SpaceCheckpoints>;
}

// Mirrors the ACO memoryPeer contract. Names and paths are not project identities.
export function projectMemoryScope(projectId: string) {
  return (
    "peer:project-" +
    Array.from(new TextEncoder().encode(projectId), (n) => n.toString(16).padStart(2, "0")).join("")
  );
}

export const spaceFileId = (cwd: string, path: string) => "file:" + JSON.stringify([cwd, path]);
const sessionId = (id: string) => "session:" + id;
const botId = (id: string) => "bot:" + id;
const memberId = (id: string) => "member:" + id;
const commitId = (hash: string) => "git:" + hash;
const join = (...parts: (string | undefined | null)[]) => parts.filter(Boolean).join(" · ");

// A late bot reply or a wake can make yesterday's task the most active
// session. The clock follows the user's decisions, not reply timestamps.
export function latestSpacePrompt(
  thread: Pick<EnvironmentThreadShell, "latestUserAuthoredMessageAt" | "latestUserMessageAt">,
) {
  const at =
    thread.latestUserAuthoredMessageAt === undefined
      ? thread.latestUserMessageAt
      : thread.latestUserAuthoredMessageAt;
  return at ? Date.parse(at) || 0 : 0;
}

export function projectSessionRoots(
  threads: readonly (VisibleThreadListThread &
    PacSidebarThread &
    Parameters<typeof isBotThread>[0])[],
  delegatedUnderParent: ReadonlySet<string>,
) {
  const visible = projectListThreads(threads, delegatedUnderParent);
  const roots = new Map<string, string>();
  for (const { root, branches } of orderedProjectGroups(visible, true)) {
    roots.set(root.id, sessionId(root.id));
    for (const branch of branches) roots.set(branch.id, sessionId(root.id));
  }
  return roots;
}

export function buildSpaceOverview(
  input: OverviewData,
  gt: ReturnType<typeof useGT>,
): SpaceOverview {
  const { workspace, projectId, environmentId, activity, linked } = input;
  const nodes = new Map<string, SpaceNode>();
  const edges = new Map<string, SpaceEdge>();
  const events: SpaceEvent[] = [];
  const add = (node: SpaceNode) => {
    nodes.set(node.id, node);
    return node.id;
  };
  const link = (from: string, to: string, label: string) => {
    if (from !== to) edges.set(JSON.stringify([from, to, label]), { from, to, label });
  };
  const project = add({
    kind: "project",
    id: "project:" + projectId,
    label: input.name,
    detail: workspace,
  });
  const computer = add({
    kind: "computer",
    id: "computer:" + environmentId,
    label: input.computerName,
  });
  link(project, computer, gt`Computer`);
  if (linked) {
    const device = add({
      kind: "computer",
      id: "device:" + linked.device.id,
      label: linked.device.name,
      detail: linked.remotePath ?? linked.device.folder,
    });
    link(project, device, gt`Linked device`);
  }

  const bots = new Map(input.bots.map((bot) => [bot.botId, bot]));
  function includeBot(id: string) {
    const bot = bots.get(id);
    if (!bot) return;
    return add({
      kind: "bot",
      id: botId(id),
      botId: id,
      label: bot.name,
      detail: bot.role,
      ...(bot.model && { model: bot.model }),
      ...(bot.paused ? { status: "paused" } : bot.activity && { status: bot.activity.status }),
    });
  }
  for (const bot of input.defaultBots) {
    const id = includeBot(bot.botId);
    if (id) link(project, id, gt`Default project`);
  }

  // Same order as the Work list.
  const threads = sortPacProjectThreads(
    input.threads.filter(
      (t) => t.environmentId === environmentId && t.projectId === projectId && !t.deletedAt,
    ),
    input.threadOrder,
  );
  const sessions = new Set(threads.map((t) => sessionId(t.id)));
  const roots = projectSessionRoots(threads, input.delegatedUnderParent);
  const actors = new Map<string, string[]>();
  for (const thread of threads) {
    const message = thread.source.latestVisibleMessage;
    const reply = message?.role === "assistant" ? message.text.trim().replace(/\s+/gu, " ") : "";
    const excerpt = reply
      ? gt`Latest reply` + " · " + (reply.length > 200 ? reply.slice(0, 200) + "…" : reply)
      : "";
    const parent =
      thread.lineage.parentThreadId ??
      (thread.forkedFrom?.type === "run" ? thread.forkedFrom.threadId : null);
    const parentId = parent && sessions.has(sessionId(parent)) ? sessionId(parent) : null;
    const sessionRootId = roots.get(thread.id);
    const status = resolvePacThreadStatus(thread);
    const id = add({
      ...(sessionRootId && {
        sessionRootId,
        modelKinds: resolvePacThreadModelKinds(thread),
        threadStatus: status,
        pinned: thread.pinnedAt != null,
      }),
      ...(thread.archivedAt &&
        !isBotThread(thread) &&
        !thread.lineage.workflowStep &&
        !thread.lineage.sideChat &&
        thread.lineage.relationshipToParent !== "subagent" && { archivedSession: true }),
      ...(parentId && thread.lineage.relationshipToParent === "fork" && { nativeParent: parentId }),
      sessionCreatedAt: thread.createdAt,
      ...(parentId && {
        parentSessionId: parentId,
        subagent: thread.lineage.relationshipToParent === "subagent",
      }),
      sessionType: join(
        thread.archivedAt && gt`Archived`,
        isBotThread(thread) ? gt`Bot` : null,
        thread.lineage.sideChat ? gt`Side chat` : null,
      ),
      kind: "session",
      id: sessionId(thread.id),
      threadId: thread.id,
      ...(thread.worktreePath && { cwd: thread.worktreePath }),
      label: thread.title,
      date: thread.updatedAt,
      model: thread.modelSelection.model,
      detail: join(thread.branch, thread.worktreePath, thread.archivedAt && gt`Archived`, excerpt),
      status,
    });
    link(id, computer, gt`Computer`);
    if (parentId)
      link(
        parentId,
        id,
        thread.lineage.relationshipToParent === "subagent"
          ? gt`Subagent`
          : thread.lineage.sideChat
            ? gt`Side chat`
            : gt`Fork`,
      );
    else link(project, id, gt`Threads`);
    const owners: string[] = [];
    for (const tag of thread.source.tags ?? []) {
      if (!tag.startsWith(BOT_THREAD_TAG_PREFIX)) continue;
      const owner = includeBot(tag.slice(BOT_THREAD_TAG_PREFIX.length));
      if (owner) {
        owners.push(owner);
        link(owner, id, gt`Started session`);
      }
    }
    actors.set(id, owners);
    events.push({
      id,
      date: message ? DateTime.formatIso(message.updatedAt) : thread.updatedAt,
      title: thread.title,
      ...(reply && { body: reply.length > 180 ? reply.slice(0, 180) + "…" : reply }),
      detail: join(gt`Threads`, thread.modelSelection.model, thread.branch, excerpt),
      nodeIds: [id, ...owners, ...(parentId ? [parentId] : []), computer],
    });
  }

  const memoryScope = projectMemoryScope(projectId);
  for (const item of input.memories ?? []) {
    const memory = projectNote(item);
    if (
      memory.scope !== memoryScope ||
      memory.pending ||
      !memory.updatedAt ||
      (memory.lifecycle ?? "active") !== "active" ||
      (memory.visibility ?? "project_private") !== "project_private" ||
      memory.memoryType === "user" ||
      memory.memoryType === "reference"
    )
      continue;
    const title = memory.hook?.trim() || memory.abstract?.trim();
    if (!title) continue;
    const source = memory.sourceThreadId ?? memory.originThreadId;
    const session = source && sessionId(source);
    const body = memory.abstract?.trim();
    events.push({
      id: "memory:" + memory.uri,
      date: memory.updatedAt,
      ...(memory.actor && {
        actor:
          memory.actor === "user"
            ? gt`You`
            : memory.actor === "auto"
              ? gt`Auto-organized`
              : gt`Agent`,
      }),
      title,
      ...(body && body !== title && { body }),
      nodeIds: session && sessions.has(session) ? [session, ...(actors.get(session) ?? [])] : [],
    });
  }
  // These are the user's original words, never an inferred decision or an agent reply.
  for (const message of input.messages ?? []) {
    if (!message.user || !message.text?.trim() || !message.at) continue;
    events.push({
      id: "note:" + message.id,
      date: message.at,
      title: message.text.trim(),
      actor: message.author || gt`You`,
      nodeIds: [],
    });
  }

  // A relative path belongs to a particular checkout. A home-relative output is the same file
  // only when the computer explicitly maps its project root into Files.
  function file(path: string, cwd: string, detail: string, date?: string, homePath?: string) {
    const relative = cwd
      ? workspaceRelativeFilePath(resolveWorkspaceFilePath(path, cwd), cwd)
      : path;
    if (!relative || relative === "." || relative.split(/[\\/]/u).includes("..")) return;
    const id = spaceFileId(cwd, relative);
    const existing = nodes.get(id);
    const latest = !existing?.date || (date && Date.parse(date) > Date.parse(existing.date));
    return add({
      kind: "file",
      id,
      label: relative,
      path: relative,
      cwd,
      ...existing,
      ...(latest && { detail, ...(date && { date }) }),
      ...(homePath && { homePath }),
    });
  }
  let partial = Boolean(
    activity?.truncated ||
    (activity?.truncated === undefined &&
      (activity?.commits.length === 30 || activity?.changedFiles.length === 100)),
  );
  for (const [threadId, projection] of input.changes) {
    const session = sessionId(threadId);
    if (!sessions.has(session)) continue;
    const scopes = new Map(projection.checkpointScopes.map((s) => [s.id, s]));
    for (const checkpoint of projection.checkpoints) {
      if (checkpoint.threadId !== threadId || checkpoint.status !== "ready" || !checkpoint.runId)
        continue;
      const scope = scopes.get(checkpoint.scopeId);
      if (
        !scope ||
        scope.threadId !== threadId ||
        (checkpoint.appRunOrdinal === null && !scope.repositoryPath)
      )
        continue;
      const date = DateTime.formatIso(checkpoint.capturedAt);
      if ((checkpoint.filesTotal?.count ?? 0) > checkpoint.files.length) partial = true;
      const changed: string[] = [];
      const createdFileIds: string[] = [];
      let additions = 0;
      let deletions = 0;
      for (const entry of checkpoint.files) {
        const id = file(
          entry.path,
          scope.cwd,
          join(gt`Session changes`, "+" + entry.additions + " −" + entry.deletions),
          date,
        );
        if (!id) continue;
        link(
          session,
          id,
          entry.kind === "added" ? gt`Added` : entry.kind === "deleted" ? gt`Deleted` : gt`Changed`,
        );
        changed.push(id);
        if (entry.kind === "added") createdFileIds.push(id);
        additions += entry.additions;
        deletions += entry.deletions;
      }
      if (changed.length) {
        events.push({
          id: "checkpoint:" + checkpoint.id,
          runId: checkpoint.runId,
          date,
          title: nodes.get(session)!.label,
          detail: join(gt`Session changes`, "+" + additions + " −" + deletions),
          ...(createdFileIds.length && { createdFileIds }),
          ...(checkpoint.files.every((file) => file.kind === "modified") &&
            (checkpoint.filesTotal?.count ?? changed.length) === changed.length && {
              modifiedOnly: true,
            }),
          nodeIds: [session, ...changed, ...(actors.get(session) ?? []), computer],
        });
      }
    }
  }
  for (const artifact of input.artifacts) {
    const source = artifact.threadId ?? artifact.source?.threadId;
    const session = source ? sessionId(source) : null;
    const relative = workspaceRelativeFilePath(artifact.path, input.homeRoot);
    if (session ? !sessions.has(session) : !relative) continue;
    if (
      /^(?:[\\/]|[A-Za-z]:|~[\\/])/u.test(artifact.path) ||
      artifact.path.split(/[\\/]/u).includes("..")
    )
      continue;
    const id = file(
      relative ?? artifact.path,
      relative ? workspace : "",
      gt`Session output`,
      artifact.at,
      artifact.path,
    );
    if (!id) continue;
    const bot = artifact.botId ?? artifact.source?.botId;
    const owner = bot && includeBot(bot);
    if (owner) link(owner, id, gt`Produced`);
    link(session ?? project, id, gt`Session output`);
    events.push({
      id: "artifact:" + artifact.id,
      date: artifact.at,
      title: artifact.title || artifact.path.split("/").at(-1) || artifact.path,
      output: artifact,
      ...(artifact.description && { body: artifact.description }),
      detail: join(gt`Session output`, artifact.description),
      ...(artifact.source?.model && { model: artifact.source.model }),
      ...(artifact.source?.kind === "user" && { actor: artifact.source.label || gt`You` }),
      ...(!owner && artifact.source?.kind === "bot" && { actor: artifact.source.label }),
      ...(artifact.source?.kind === "app" && { actor: artifact.source.label }),
      nodeIds: [
        id,
        ...(session ? [session] : []),
        ...(owner ? [owner] : session ? (actors.get(session) ?? []) : []),
        computer,
      ],
    });
  }
  for (const path of activity?.changedFiles ?? []) {
    const id = file(path, workspace, gt`Uncommitted changes`);
    if (id) link(project, id, gt`Uncommitted changes`);
  }

  for (const path of input.projectFiles ?? []) {
    if (nodes.has(spaceFileId(workspace, path))) continue;
    const id = file(path, workspace, gt`Project files`);
    if (id) link(project, id, gt`File`);
  }

  const detail =
    input.detail?.projectId === projectId && !input.detail.sharedFrom ? input.detail : undefined;
  const members = PAC_SPACE_COLLABORATION_ENABLED ? detail?.members : undefined;
  for (const member of members ?? []) {
    const id = add({
      kind: "member",
      id: memberId(member.id),
      label: member.name,
      status: member.role,
    });
    link(project, id, gt`Member`);
  }
  for (const issue of activity?.issues ?? []) {
    const id = add({
      kind: "issue",
      id: "issue:" + issue.number,
      issueNumber: issue.number,
      label: issue.title,
      status: issue.state,
      ...(issue.updatedAt && { date: issue.updatedAt }),
      detail: join("#" + issue.number, issue.author, issue.body),
    });
    link(project, id, gt`Issue`);
    const source =
      issue.sourceRef &&
      (issue.source === "bot"
        ? includeBot(issue.sourceRef)
        : issue.source === "agent"
          ? sessionId(issue.sourceRef)
          : issue.source === "human"
            ? memberId(issue.sourceRef)
            : undefined);
    const author = source && nodes.has(source) ? source : null;
    if (author) link(author, id, gt`Author`);
    if (issue.createdAt)
      events.push({
        id,
        date: issue.createdAt,
        title: issue.title,
        ...(issue.body && { body: issue.body }),
        actor: issue.author,
        detail: join(gt`Issue`, "#" + issue.number),
        nodeIds: author ? [id, author] : [id],
      });
    if (issue.updatedAt && (issue.updatedByMemberId || issue.updatedAt !== issue.createdAt)) {
      const member = issue.updatedByMemberId && nodes.get(memberId(issue.updatedByMemberId));
      const state = issue.state === "closed" ? gt`Closed issue` : gt`Open issue`;
      if (member) link(member.id, id, gt`Updated by`);
      events.push({
        id: id + ":state",
        date: issue.updatedAt,
        title: issue.title,
        detail: join("#" + issue.number, state),
        ...(member && { actor: member.label }),
        nodeIds: member ? [id, member.id] : [id],
      });
    }
  }
  for (const commit of activity?.commits ?? []) {
    const id = add({
      kind: "commit",
      id: commitId(commit.hash),
      label: commit.message,
      hash: commit.hash,
      date: commit.date,
      detail: join(commit.shortHash, commit.author),
    });
    link(project, id, gt`Commit`);
    const files = [];
    for (const path of commit.files ?? []) {
      const ref = file(path, workspace, join(commit.shortHash, commit.author), commit.date);
      if (ref) {
        link(id, ref, gt`Changed`);
        files.push(ref);
      }
    }
    events.push({
      id,
      date: commit.date,
      title: commit.message,
      detail: commit.shortHash,
      actor: commit.author,
      nodeIds: [id, computer, ...files],
    });
  }
  for (const commit of detail?.commits ?? []) {
    const id = add({
      kind: "commit",
      id: "sync:" + commit.id,
      recordId: commit.id,
      label: commit.title,
      date: commit.createdAt,
      detail: join(commit.authorName, commit.summary),
      ...(commit.gitCommitHash && { hash: commit.gitCommitHash }),
    });
    link(project, id, gt`Sync`);
    const ids = [id];
    const related = (ref: string, label: string) => {
      if (!nodes.has(ref)) return;
      link(ref, id, label);
      ids.push(ref);
    };
    related(memberId(commit.authorId), gt`Author`);
    if (commit.gitCommitHash) related(commitId(commit.gitCommitHash), gt`Commit`);
    if (commit.sourceRef && commit.sourceKind === "session")
      related(sessionId(commit.sourceRef), gt`Threads`);
    if (commit.sourceRef && commit.sourceKind === "bot") {
      includeBot(commit.sourceRef);
      related(botId(commit.sourceRef), gt`Bot`);
    }
    if (commit.sourceComputer) {
      const ref = add({
        kind: "computer",
        id: "source:" + commit.sourceComputer,
        label: commit.sourceComputer,
      });
      related(ref, gt`Source computer`);
    }
    for (const path of commit.files) {
      const ref = file(path, workspace, gt`Sync`, commit.createdAt);
      if (ref) {
        link(id, ref, gt`File`);
        ids.push(ref);
      }
    }
    events.push({
      id,
      date: commit.createdAt,
      title: commit.title,
      actor: commit.authorName,
      detail: commit.summary,
      ...(commit.summary && { body: commit.summary }),
      nodeIds: [...new Set(ids)],
    });
  }
  return {
    bots: input.bots,
    nodes: [...nodes.values()],
    edges: [...edges.values()],
    events: [...new Map(events.map((event) => [event.id, event])).values()]
      .filter((event) => Number.isFinite(Date.parse(event.date)))
      .sort((a, b) => Date.parse(b.date) - Date.parse(a.date)),
    ...(partial && { warning: gt`Some changes could not be shown.` }),
  };
}
