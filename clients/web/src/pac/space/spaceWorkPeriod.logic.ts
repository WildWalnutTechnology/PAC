import type { SpaceEvent, SpaceNode, SpaceOverview, WorkTurn } from "./spaceOverview.types";
import type { WorkDecision } from "./spaceWorkDecisions.logic";
import { turnKey } from "./spaceTimeline.logic";
import {
  deliverySummary,
  summarizeWork,
  recapSentences,
  workDecisions,
} from "./spaceWorkSummary.logic";
import { workMoments, type WorkMoment, type WorkSnapshot } from "./spaceWorkTree.logic";

const keyOf = (turn: WorkTurn) => JSON.stringify([turn.sessionId, turn.runId]);

// A reply can precede its final provider report. Use the same boundary when
// drawing each tick and when partitioning the work, including historical ticks.
function endOf(moment: WorkMoment, turn: WorkTurn | undefined) {
  const completed = turn && Date.parse(turn.date);
  return completed !== undefined && completed > moment.time ? completed : moment.time;
}

export function workClock(overview: SpaceOverview, records: readonly SpaceEvent[]) {
  const turns = new Map(overview.workTurns?.map((turn) => [keyOf(turn), turn]));
  const times = workMoments(records).map((moment) => endOf(moment, turns.get(moment.key)));
  return { moments: [...new Set(times)].sort((a, b) => a - b) };
}

export interface PeriodModel {
  key: string;
  model: string;
  session: SpaceNode | undefined;
  bots: string[];
  duration?: number;
}

interface PeriodRun {
  turn?: WorkTurn;
  records: readonly SpaceEvent[];
}

function groupModels(
  runs: ReadonlyMap<string, PeriodRun>,
  overview: SpaceOverview,
  nodes: WorkSnapshot["nodes"],
) {
  const sessions = new Map(
    overview.events.filter((e) => e.id.startsWith("session:")).map((e) => [e.id, e]),
  );
  const groups = new Map<string, PeriodModel>();
  for (const [runKey, { turn, records }] of runs) {
    if (turn?.turnTokenUsage?.localCommand) continue;
    // A fork's first session is the author. Other session ids are ancestors.
    const sessionId =
      turn?.sessionId ?? records[0]?.nodeIds.find((id) => id.startsWith("session:"));
    const session = sessionId ? nodes.get(sessionId) : undefined;
    const model =
      turn?.turnTokenUsage?.models?.join(" / ") ||
      turn?.reportedModel ||
      records.find((event) => event.model)?.model ||
      turn?.model ||
      "";
    const bots = new Map<string, string>();
    for (const event of records) {
      const source = event.output?.source;
      const botId = event.output?.botId ?? source?.botId;
      const bot = botId ? nodes.get("bot:" + botId) : undefined;
      if (bot) bots.set(bot.id, bot.label);
      else if (source?.kind === "bot" && source.label)
        bots.set(botId ?? source.label, source.label);
    }
    if (!bots.size) {
      const owners = records.flatMap((event) =>
        event.nodeIds.filter((id) => id.startsWith("bot:")),
      );
      const ids = owners.length ? owners : sessionId ? sessions.get(sessionId)?.nodeIds : undefined;
      for (const id of ids ?? []) {
        const node = nodes.get(id);
        if (node?.kind === "bot") bots.set(id, node.label);
      }
    }
    const key = JSON.stringify([
      model,
      sessionId ?? (bots.size ? null : runKey),
      [...bots.keys()].sort(),
    ]);
    const group = groups.get(key);
    // The same model in two sessions is two separate rows. Repeated runs in
    // one session share a row, but may overlap, so do not sum their durations.
    if (group) {
      delete group.duration;
      continue;
    }
    const entry: PeriodModel = { key, model, session, bots: [...bots.values()] };
    if (turn?.startedAt != null && Date.parse(turn.date) > turn.startedAt)
      entry.duration = Date.parse(turn.date) - turn.startedAt;
    groups.set(key, entry);
  }
  return [...groups.values()];
}

const registrationLagMs = 5000;

interface PeriodFile {
  name: string;
  at: number;
  node?: SpaceNode;
  event?: SpaceEvent;
}

// Each boundary belongs to the interval ending there. Include turns that have
// no tick of their own (e.g. a branch), once per session/run, never per artifact.
export function workPeriod(
  overview: SpaceOverview,
  nodes: WorkSnapshot["nodes"],
  work: WorkSnapshot["work"],
  moments: readonly number[],
  at: number | null,
  decision?: WorkDecision,
) {
  const end = decision?.end ?? at ?? moments.at(-1);
  if (end === undefined || (!decision && !work.length)) return;
  const previous = decision ? undefined : moments.findLast((time) => time < end);
  const turns = new Map(overview.workTurns?.map((turn) => [keyOf(turn), turn]));
  const rows = work.filter((row) => {
    if (decision) return decision.keys.has(row.key);
    const time = endOf(row, turns.get(row.key));
    return time <= end && (previous === undefined || time > previous);
  });
  const rowKeys = new Set(rows.map((row) => row.key));
  const starts = rows.flatMap((row) => {
    const turn = turns.get(row.key);
    return turn?.startedAt != null && turn.startedAt < end ? [turn.startedAt] : [];
  });
  const start = decision?.start ?? previous ?? (starts.length ? Math.min(...starts) : undefined);
  // The first stop can represent multiple registered files even when the
  // provider didn't report a start. Keep the files without inventing a start.
  const earliest =
    start ??
    rows.reduce(
      (time, row) =>
        row.records.reduce((first, event) => Math.min(first, Date.parse(event.date)), time),
      end,
    );
  const inPeriod = (time: number) =>
    time <= end && (previous !== undefined ? time > previous : time >= earliest);
  const runs = new Map<string, PeriodRun>();
  const decisions = new Set(decision?.quotes);
  const facts: { time: number; text: string }[] = [];
  const consider = (text: string) => {
    for (const choice of workDecisions(text)) decisions.add(choice);
  };
  for (const row of rows) {
    const turn = turns.get(row.key);
    // A note is the request, never evidence of work done.
    if (row.head.id.startsWith("note:")) continue;
    if (row.body) {
      const concise =
        turn && /^(?:你完成了「|Completed )/u.test(row.body)
          ? summarizeWork(row.title, turn, "table").body
          : undefined;
      facts.push({ time: endOf(row, turn), text: concise || row.body });
    }
    if (
      turn ||
      row.records.some(
        (event) =>
          event.model ||
          event.runId ||
          event.id.startsWith("session:") ||
          event.output?.source?.runId ||
          event.output?.source?.kind === "bot" ||
          event.output?.botId ||
          event.output?.source?.botId,
      )
    )
      runs.set(row.key, { records: row.records, ...(turn && { turn }) });
  }
  for (const [key, turn] of turns) {
    if (decision ? !decision.keys.has(key) : !inPeriod(Date.parse(turn.date))) continue;
    if (!runs.has(key)) runs.set(key, { turn, records: [] });
    if (rowKeys.has(key)) continue;
    const summary = summarizeWork(nodes.get(turn.sessionId)?.label ?? "", turn, "table");
    if (summary.body) facts.push({ time: Date.parse(turn.date), text: summary.body });
  }
  for (const quote of overview.quotes ?? []) {
    if (!decision && inPeriod(Date.parse(quote.date))) consider(quote.body ?? quote.title);
  }

  const files = new Map<string, PeriodFile>();
  // A checkpoint can settle just after its own session/run has ended. Keep
  // the recorded time and version, and never move a delivery off its own tick.
  const ticks = new Set(moments);
  function fileInPeriod(time: number, turn: WorkTurn | undefined) {
    if (turn && !ticks.has(time)) {
      const completed = Date.parse(turn.date);
      if (time > completed && time - completed <= registrationLagMs && ticks.has(completed))
        return inPeriod(completed);
    }
    return inPeriod(time);
  }
  const selected = [...runs.values()];
  const replay = selected.length > 0 && selected.every(({ turn }) => turn?.replay);
  let modified = selected.some(({ turn }) => turn?.modifiedOnly && !turn.replay);
  for (const event of overview.events) {
    const time = Date.parse(event.date);
    const isFile = event.output || event.id.startsWith("checkpoint:");
    const key = isFile && turnKey(event);
    const turn = key ? turns.get(key) : undefined;
    if (turn?.replay && !event.output) continue;
    if (
      decision
        ? !decision.keys.has(turnKey(event) ?? event.id) || !inPeriod(time)
        : !fileInPeriod(time, turn)
    )
      continue;
    if (event.modifiedOnly) modified = true;
    // Only a registered delivery or an explicit creation qualifies. A file
    // referenced by a session, a read, or a diff alone is not a deliverable.
    const ids = event.output ? event.nodeIds : event.createdFileIds;
    for (const id of ids ?? []) {
      const node = nodes.get(id);
      if (node?.kind !== "file") continue;
      const last = files.get(id);
      // Prefer a registered version over a creation marker for the same file.
      if (last?.event?.output && !event.output) continue;
      if (last && Boolean(last.event?.output) === Boolean(event.output) && last.at >= time)
        continue;
      files.set(id, { name: node.label, at: time, node, event });
    }
  }
  const known = new Set<string>();
  for (const { node } of files.values()) {
    if (!node) continue;
    const path = node.path ?? node.label;
    known.add(path);
    if (node.cwd) known.add(node.cwd + "/" + path);
    if (node.homePath) known.add(node.homePath);
  }
  for (const turn of turns.values()) {
    if (turn.replay || (decision && !decision.keys.has(keyOf(turn)))) continue;
    for (const file of turn.createdFiles ?? []) {
      if ((decision ? inPeriod(file.at) : fileInPeriod(file.at, turn)) && !known.has(file.path))
        files.set(file.path, { name: file.path, at: file.at });
    }
    // A delivery belongs to the reply that handed it over, even when the
    // underlying write ran earlier. Keep a registered snapshot in preference.
    if (!runs.has(keyOf(turn))) continue;
    for (const path of turn.deliveredFiles ?? []) {
      if (known.has(path) || files.has(path)) continue;
      const node = overview.nodes.find(
        (node) => node.kind === "file" && node.path === path && node.cwd,
      );
      files.set(path, { name: path, at: Date.parse(turn.date), ...(node && { node }) });
    }
  }
  // Keep actions and outcomes in time order. Do not promote a session name
  // or an instruction to a result when a run has no recorded work.
  const sentences = new Set<string>();
  const split = /(?<=[。！？])|(?<=[.!?])\s+|\n/u;
  const normalize = (text: string) => text.trim().replace(/[。.!！]$/u, "");
  const requests = new Set([...decisions].flatMap((text) => text.split(split).map(normalize)));
  for (const { text } of facts.sort((a, b) => a.time - b.time)) {
    for (const part of text.split(split)) {
      const sentence = part.trim();
      if (!sentence || requests.has(normalize(sentence))) continue;
      sentences.add(
        /[。！？.!?]$/u.test(sentence)
          ? sentence
          : sentence + (/\p{Script=Han}/u.test(sentence) ? "。" : "."),
      );
    }
  }
  const recap = recapSentences([...sentences], 3)
    .join(" ")
    .replace(/([。！？]) (?=\p{Script=Han})/gu, "$1");
  const delivery = rows.find((row) => row.records.some((event) => event.output));
  const published = selected.find(({ turn }) => turn?.deliveredFiles?.length)?.turn;
  const fallback =
    delivery?.records.find((event) => event.output)?.title ??
    (published?.deliveredFiles &&
      deliverySummary(published.replies.at(-1) ?? "", published.deliveredFiles)) ??
    files.values().next().value?.name.split(/[\\/]/u).at(-1);
  return {
    start,
    end,
    summary: recap || (fallback && !requests.has(normalize(fallback)) ? fallback : undefined),
    decisions: [...decisions],
    models: groupModels(runs, overview, nodes),
    emptyReason: replay ? "replay" : modified ? "modified" : "none",
    files: [...files.values()].sort((a, b) => a.at - b.at),
  };
}
