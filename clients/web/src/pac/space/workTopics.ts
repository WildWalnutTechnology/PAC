import {
  isWorkPlaceholder,
  type ProjectWorkMap,
  type SessionWork,
  type WorkDependency,
} from "@t3tools/pac-contracts";
import type { SpaceNode, SpaceOverview, SpaceEvent } from "./spaceOverview.types";
import type { WorkSnapshot } from "./spaceWorkTree.logic";
import { summarizeWork } from "./spaceWorkSummary.logic";

export type WorkRelation = {
  node: SpaceNode;
  incoming: boolean;
  kind: WorkDependency["kind"] | "owner";
  evidence: string;
};

export function contentKey(title: string) {
  return title.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
}

export function workTopics(
  tree: WorkSnapshot,
  map: ProjectWorkMap | undefined,
  overview: SpaceOverview,
  owners: Readonly<Record<string, string>>,
  choices: readonly SpaceEvent[] = [],
  recap?: { session: string; title: string | undefined; body: string },
) {
  const visible = new Map(
    [...tree.roots, ...Array.from(tree.children.values()).flat(), ...tree.bots].map((n) => [
      n.id,
      n,
    ]),
  );
  const assignments = new Map<string, SessionWork>();
  const related = new Map<string, WorkRelation[]>();
  function link(from: string, to: string, kind: WorkRelation["kind"], evidence: string) {
    const a = visible.get(from),
      b = visible.get(to);
    if (!a || !b || a === b) return;
    function add(id: string, node: SpaceNode, incoming: boolean) {
      const group = related.get(id) ?? [];
      group.push({ node, incoming, kind, evidence });
      related.set(id, group);
    }
    add(to, a, true);
    add(from, b, false);
  }
  for (const s of map?.sessions ?? []) {
    const id = "session:" + s.threadId;
    if (!visible.has(id)) continue;
    assignments.set(id, s);
    for (const d of s.dependencies) link("session:" + d.upstream, id, d.kind, d.evidence);
  }
  const natural = new Map(
    overview.events
      .filter((e) => e.id.startsWith("session:"))
      .map((e) => [e.id, e.nodeIds.find((k) => k.startsWith("bot:"))]),
  );
  for (const [id, n] of visible) {
    if (!n.sessionRootId) continue;
    const owner = owners[id] ?? natural.get(id);
    if (owner) link(owner, id, "owner", "");
  }
  // Only the output column is grouped. Preserve the original tree and each
  // contributor's identity even when older ACO hosts have no topic metadata.
  const topics = new Map<string, SpaceNode[]>();
  const members = new Map<string, SpaceNode[]>();
  const names = new Map<string, string>();
  const known = new Map<string, string>();
  const roots = tree.roots.filter((node) => !node.subagent);
  for (const node of roots) {
    const item = assignments.get(node.id);
    const key = contentKey(node.label);
    if (
      key &&
      !isWorkPlaceholder(key) &&
      item?.topic &&
      !isWorkPlaceholder(item.topic) &&
      !item.topicLocked &&
      !known.has(key)
    )
      known.set(key, item.topic);
  }
  const results = new Map<string, SpaceNode[]>();
  for (const node of roots) {
    const item = assignments.get(node.id);
    const label = contentKey(node.label);
    const inferred = known.get(label) || item?.topic;
    const topic = item?.topicLocked
      ? item.topic
      : (node.id === recap?.session && recap.title) ||
        (inferred && !isWorkPlaceholder(inferred) ? inferred : undefined) ||
        (!isWorkPlaceholder(label) && node.label.trim()) ||
        "";
    const key = contentKey(topic);
    const name = names.get(key) ?? topic;
    names.set(key, name);
    const group = topics.get(name) ?? [];
    group.push(node);
    topics.set(name, group);
    const identity = JSON.stringify([key, isWorkPlaceholder(label) ? node.id : label || node.id]);
    const producers = results.get(identity) ?? [];
    producers.push(node);
    results.set(identity, producers);
    members.set(node.id, producers);
  }
  // Branches provide evidence for the parent result. They remain individually
  // addressable in the left tree, but never become headings on the right.
  const contentId = (id: string) => {
    const root = visible.get(id)?.sessionRootId ?? id;
    return members.get(root)?.[0]?.id ?? root;
  };
  const contributors = new Map<string, SpaceNode[]>();
  for (const node of visible.values()) {
    if (!node.sessionRootId || node.id === node.sessionRootId) continue;
    const id = contentId(node.id);
    const children = contributors.get(id) ?? [];
    children.push(node);
    contributors.set(id, children);
  }
  return {
    visible,
    topics,
    members,
    assignments,
    recap,
    related,
    choices,
    contributors,
    contentId,
    latestWork: tree.latestWork,
  };
}

export type TopicRibbon = { source: string; ids: string[]; time: number | null };

/** The colored bar represents the entire topic. Keep one ribbon per visible
 * source and retain each result id for tracing through a folded branch. */
export function topicRibbons(
  group: readonly SpaceNode[],
  groups: ReturnType<typeof workTopics>,
  route: (id: string) => string,
) {
  const ribbons = new Map<string, TopicRibbon>();
  function add(owner: SpaceNode, producer: SpaceNode) {
    const source = route(owner.id);
    const ribbon: TopicRibbon = ribbons.get(source) ?? { source, ids: [], time: null };
    const result = groups.contentId(producer.id);
    if (!ribbon.ids.includes(result)) ribbon.ids.push(result);
    const time = groups.latestWork.get(producer.id);
    if (time !== undefined && time > (ribbon.time ?? -Infinity)) ribbon.time = time;
    ribbons.set(source, ribbon);
  }
  function connect(node: SpaceNode) {
    add(node, node);
    for (const link of groups.related.get(node.id) ?? []) {
      if (link.incoming) add(link.node, node);
    }
  }
  for (const node of group) {
    connect(node);
    for (const child of groups.contributors.get(node.id) ?? []) connect(child);
  }
  return [...ribbons.values()];
}

export function sessionDetail(
  n: SpaceNode,
  overview: SpaceOverview,
  tree: WorkSnapshot,
  work: WorkSnapshot["work"],
  topics: ReturnType<typeof workTopics>,
  at: number | null,
) {
  const isBot = n.kind === "bot";
  const owned = new Set(
    (topics.related.get(n.id) ?? [])
      .filter((r) => r.kind === "owner" && !r.incoming)
      .map((r) => r.node.id),
  );
  const ids = isBot ? owned : new Set([n.id]);
  const reports = [...ids].flatMap((id) => topics.assignments.get(id) ?? []);
  const contributions = new Set(reports.flatMap((r) => r.contributions));
  const visible = (stamp: string) => at === null || Date.parse(stamp) <= at;
  const mine = (event: SpaceEvent) => {
    const session = event.nodeIds.find((id) => id.startsWith("session:"));
    return (
      visible(event.date) &&
      ((session && ids.has(session)) || (isBot && event.nodeIds.includes(n.id)))
    );
  };
  const history = work.filter((w) => w.records.some(mine));
  const files = new Map<string, { node: SpaceNode; event: SpaceEvent }>();
  const decisions = new Set(
    topics.choices.filter(mine).map((message) => message.body ?? message.title),
  );
  let latest = "";
  let last = -Infinity;
  for (const turn of overview.workTurns ?? []) {
    if (!ids.has(turn.sessionId) || !visible(turn.date) || turn.replay) continue;
    const body = summarizeWork(tree.nodes.get(turn.sessionId)?.label ?? "", turn, "table").body;
    if (body && Date.parse(turn.date) > last) {
      last = Date.parse(turn.date);
      latest = body;
    }
  }
  for (const e of overview.events) {
    if (!mine(e)) continue;
    for (const id of (e.output ? e.nodeIds : e.createdFileIds) ?? []) {
      const file = tree.nodes.get(id),
        prior = files.get(id);
      if (file?.kind !== "file" || (prior?.event.output && !e.output)) continue;
      if (
        !prior ||
        (!prior.event.output && e.output) ||
        Date.parse(e.date) > Date.parse(prior.event.date)
      )
        files.set(id, { node: file, event: e });
    }
  }
  const row = history.find((w) => w.body);
  const progress =
    (!isBot && reports[0]?.progress) || (row && row.time >= last ? row.body : latest) || latest;
  return {
    history,
    files: [...files.values()],
    decisions: [...decisions],
    contributions: [...contributions],
    progress,
  };
}

/** Content headings collect the sessions producing the group's results.
 * Only explicit upstream links qualify as dependencies of an individual result. */
export function workTrace(
  id: string | null,
  groups: ReturnType<typeof workTopics>,
  route: (id: string) => string,
) {
  const sources = new Set<string>();
  const targets = new Set<string>();
  if (id?.startsWith("topic:") && groups.topics.has(id.slice(6))) {
    for (const node of groups.topics.get(id.slice(6))!) sources.add(route(node.id));
    targets.add(id);
  } else if (id && groups.visible.has(id)) {
    const links = groups.related.get(id) ?? [];
    if (groups.visible.get(id)?.kind === "bot") {
      sources.add(route(id));
      for (const link of links) {
        if (!link.incoming && link.kind === "owner") targets.add(groups.contentId(link.node.id));
      }
    } else {
      const members = groups.members.get(id);
      targets.add(groups.contentId(id));
      if (members && members.length > 1) {
        for (const node of members) sources.add(route(node.id));
      } else {
        for (const link of links) if (link.incoming) sources.add(route(link.node.id));
        if (!sources.size) sources.add(route(id));
      }
    }
  }
  return { sources, targets };
}

// Keep each source paired with its own destinations, including when several
// selected sessions share a collapsed row.
export function workTraces(
  ids: Iterable<string>,
  groups: ReturnType<typeof workTopics>,
  route: (id: string) => string,
) {
  const paths = new Map<string, Set<string>>();
  const targets = new Set<string>();
  for (const id of ids) {
    const trace = workTrace(id, groups, route);
    // A session has its own ribbon even when a bot or upstream session also contributed.
    if (groups.visible.get(id)?.sessionRootId) trace.sources.add(route(id));
    for (const target of trace.targets) targets.add(target);
    for (const source of trace.sources) {
      const ends = paths.get(source) ?? new Set<string>();
      for (const target of trace.targets) ends.add(target);
      paths.set(source, ends);
    }
  }
  return { paths, targets };
}

export type WorkVisits = { ids: string[]; index: number };
export function visitWork(history: WorkVisits, current: string | undefined, next: string) {
  const past = history.ids.slice(0, history.index + 1);
  if (!past.length && current) past.push(current);
  if (past.at(-1) === next && history.ids.length) return history;
  if (past.at(-1) !== next) past.push(next);
  const ids = past.slice(-100);
  return { ids, index: ids.length - 1 };
}

/** Keep the newest non-empty outcome of each producer and the latest
 * available version of each file, even if a later message had no output. */
export function workResults(work: WorkSnapshot["work"], groups: ReturnType<typeof workTopics>) {
  const summaries = new Map<string, string>();
  const files = new Map<string, Map<string, { file: SpaceNode; event: SpaceEvent | undefined }>>();
  for (const row of work) {
    const id = row.head.nodeIds.find((k) => k.startsWith("session:"));
    if (!id) continue;
    const representative = groups.contentId(id);
    const label = groups.visible.get(id)?.label;
    if (row.body?.trim() && !summaries.has(id) && contentKey(row.body) !== contentKey(label ?? ""))
      summaries.set(id, row.body);
    if (!row.files.length) continue;
    const outputs =
      files.get(representative) ??
      new Map<string, { file: SpaceNode; event: SpaceEvent | undefined }>();
    for (const file of row.files) {
      const event = row.records.find((e) => e.output && e.nodeIds.includes(file.id));
      const path = event?.output?.path || file.path || file.id;
      if (!outputs.has(path)) outputs.set(path, { file, event });
    }
    files.set(representative, outputs);
  }
  return (node: SpaceNode) => {
    const producers = groups.members.get(node.id) ?? [node];
    const outcomes = new Map<string, string>();
    for (const producer of producers) {
      const info = groups.assignments.get(producer.id);
      const text =
        producer.id === groups.recap?.session
          ? groups.recap.body
          : [info?.progress, summaries.get(producer.id), info?.contributions[0]].find(
              (line) => line?.trim() && contentKey(line) !== contentKey(producer.label),
            );
      if (text) outcomes.set(contentKey(text), text);
    }
    const representative = groups.contentId(node.id);
    const contributors = groups.contributors.get(representative) ?? [];
    const children = new Map<string, string>();
    for (const source of [...producers, ...contributors]) {
      if (source.id === groups.recap?.session) {
        if (source.parentSessionId) children.set(contentKey(groups.recap.body), groups.recap.body);
        continue;
      }
      const info = groups.assignments.get(source.id);
      // Subagent progress and task names are operational metadata. Retain
      // actual deliverables and explicit contributions, never the roster.
      const entries = [...(info?.contributions ?? [])];
      if (!source.subagent && source.parentSessionId) {
        const result = info?.progress || summaries.get(source.id);
        if (result) entries.push(result);
      }
      for (const entry of entries) {
        const key = contentKey(entry);
        if (
          key &&
          key !== contentKey(source.label) &&
          key !== contentKey(node.label) &&
          !outcomes.has(key)
        )
          children.set(key, entry);
      }
    }
    // Suppress a duplicate completion notice when the same deliverable
    // starts a longer list. Don't truncate prose or distinct versions.
    for (const line of [...outcomes.keys(), ...children.keys()]) {
      if (!/^(?:已完成|completed )/u.test(line)) continue;
      for (const match of line.matchAll(/与|和|、| and /gu)) {
        children.delete(line.slice(0, match.index));
      }
    }
    return {
      producers,
      contributors,
      outcomes: [...outcomes.values()],
      children: [...children.values()],
      outputs: [...(files.get(representative)?.values() ?? [])],
    };
  };
}
