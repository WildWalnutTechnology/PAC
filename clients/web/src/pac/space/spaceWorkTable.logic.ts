import type { SpaceEvent, SpaceOverview, WorkTurn } from "./spaceOverview.types";
import { workAction, workSubject } from "./spaceWorkSummary.logic";
import { turnKey } from "./spaceTimeline.logic";
import { workSnapshot, type WorkSnapshot } from "./spaceWorkTree.logic";

export type WorkScale = "minute" | "hour" | "day";
export type WorkItem = WorkSnapshot["work"][number] & {
  start?: number;
  end: number;
  turn?: WorkTurn;
  lanes: string[];
};
export const otherLane = "other";

// Preserve previous versions and forks here. The separate history browser still
// picks one version per file and does not show internal checkpoints as deliveries.
export function workTable(overview: SpaceOverview, records: readonly SpaceEvent[]) {
  const inputs = [...records];
  const sessions = new Map(
    overview.events.filter((e) => e.id.startsWith("session:")).map((e) => [e.id, e]),
  );
  const keys = new Set(records.map(turnKey));
  const sources = new Set(
    records.flatMap((e) => e.nodeIds.filter((id) => id.startsWith("session:")).slice(0, 1)),
  );
  const turns = new Map<string, WorkTurn>();
  const indexed = new Map(overview.nodes.map((n) => [n.id, n]));
  const bots = new Set(overview.nodes.filter((n) => n.kind === "bot").map((n) => n.id));
  const children = new Set(
    overview.nodes.filter((n) => n.sessionRootId && n.id !== n.sessionRootId).map((n) => n.id),
  );
  for (const turn of overview.workTurns ?? []) {
    const key = JSON.stringify([turn.sessionId, turn.runId]);
    turns.set(key, turn);
    const session = sessions.get(turn.sessionId);
    if (!session || keys.has(key)) continue;
    if (
      !indexed.get(session.id)?.sessionRootId &&
      !session.nodeIds.some((id) => bots.has(id)) &&
      !turn.changedPaths?.length
    )
      continue;
    const row = {
      id: "work:" + key,
      nodeIds: session.nodeIds,
      title: session.title,
      runId: turn.runId,
      model: turn.reportedModel ?? turn.model,
      date: turn.date,
    };
    inputs.push(row);
    sources.add(session.id);
    keys.add(key);
  }
  // Keep a branch's own reply even when the main project feed hides child threads.
  for (const id of children) {
    const session = sessions.get(id);
    if (session?.body && !sources.has(id)) inputs.push(session);
  }
  for (const event of overview.events) {
    if (event.id.startsWith("checkpoint:") && event.runId) inputs.push(event);
  }
  inputs.sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
  const snapshot = workSnapshot(overview, inputs, null, true);
  const items: WorkItem[] = snapshot.work
    .map((row) => {
      const turn = turns.get(row.key);
      const session = row.head.nodeIds.find((id) => id.startsWith("session:"));
      const lanes = new Set(row.ids);
      if (session) {
        if (indexed.get(session)?.sessionRootId) lanes.add(session);
        for (const id of sessions.get(session)?.nodeIds ?? []) if (bots.has(id)) lanes.add(id);
      }
      const end = turn ? Date.parse(turn.date) : row.time;
      const hasEnd = Number.isFinite(end);
      const start = turn?.startedAt;
      // A file's registration time can differ from the run's completion.
      // Never extend a bar to registration or use the thread creation date.
      return {
        ...row,
        ...(turn && { turn }),
        end: hasEnd ? end : row.time,
        ...(hasEnd && start != null && Number.isFinite(start) && start < end && { start }),
        lanes: lanes.size ? [...lanes] : [otherLane],
      };
    })
    .sort(
      (a, b) =>
        a.end - b.end ||
        a.files.length - b.files.length ||
        Number(b.lanes.some((id) => id.startsWith("bot:"))) -
          Number(a.lanes.some((id) => id.startsWith("bot:"))),
    );
  return { snapshot, items };
}

export function workFiles(item: WorkItem) {
  const paths = new Set(item.files.map((file) => file.path ?? file.label));
  const extra = [...new Set(item.turn?.changedPaths)].filter((path) => !paths.has(path));
  return { extra, paths: [...paths, ...extra] };
}

export function fileName(path: string) {
  return path.split(/[\\/]/u).at(-1)!;
}

export function labelWidth(text: string) {
  return Array.from(text).reduce((width, ch) => width + (/^[ -~]$/u.test(ch) ? 8 : 12), 0);
}

function shortLabel(text: string | undefined) {
  if (!text || labelWidth(text) <= 120) return text;
  // Drop a redundant location, never cut through the object or a qualification.
  if (/未|没|不|失败|受阻|取消/u.test(text)) return;
  const action = text.match(
    /^(?:在)?[\p{L}\d ._-]{1,20}(?:模块|组件|页面|界面|目录|项目|文件)中?((?:新增|添加|修复|更新|调整|移除|配置|优化).+)$/u,
  )?.[1];
  return action && labelWidth(action) <= 120 ? action : undefined;
}

function localStep(step: string) {
  if (/^run (?:the )?(?:unit )?tests?$/iu.test(step)) return "运行测试";
  if (/^(?:render|create|generate|plot|draw)\b.*\b(?:chart|plot|graph)s?$/iu.test(step))
    return /\bcompar(?:ison|ative)\b/iu.test(step) ? "生成对比图" : "生成图表";
  return step;
}

// Only whole, turn-specific phrases belong on the ruler. A conversation's
// name and the full finding are useful in a preview, never as bar labels.
export function workContent(
  item: WorkItem,
  sessionTitle?: string,
  locale = "zh",
  summary: Pick<WorkItem, "title" | "body"> = item,
) {
  const zh = locale.startsWith("zh");
  const turn = item.turn;
  const step = turn?.steps?.map(workSubject).findLast((s) => !!s);
  const goal = workAction(turn?.request);
  // The same thread title is copied onto many synthetic events. Only promote
  // a title if it describes this turn, or was supplied by its cached summary.
  const recap = summary.title !== item.title ? workSubject(summary.title) : undefined;
  const subject =
    item.title !== sessionTitle && item.title !== turn?.request
      ? workAction(item.title)
      : undefined;
  const path = item.files[0]?.label ?? turn?.changedPaths?.[0];
  const file = path && fileName(path);
  const searches = turn?.searches;
  const edits = turn?.edits;
  const count = edits
    ? zh
      ? "修改 " + edits + " 个文件"
      : edits + (edits === 1 ? " file changed" : " files changed")
    : searches
      ? zh
        ? "检索 " + searches + " 次"
        : searches + (searches === 1 ? " search" : " searches")
      : undefined;
  const task = zh && step ? localStep(step) : step;
  const body = summary.body?.trim();
  // A named deliverable often gives a clearer subject than a bare extension.
  const document = file && workAction(file.replace(/\.[a-z0-9]{1,8}$/iu, ""));
  const options = [recap, task, goal, subject, document, file, count];
  const heading = options.find(Boolean) || workSubject(sessionTitle ?? "");
  const caption = options.map(shortLabel).find(Boolean) ?? "";
  const description = body && body.replace(/[。.]$/u, "") !== heading ? body : undefined;
  return { caption, heading, description };
}

// A label can use the space before or after its mark. Reserve a gap once, so
// adjacent short runs never write over one another or distort their duration.
export function laneLabels(
  items: readonly WorkItem[],
  pos: (time: number) => number,
  width: number,
  caption: (item: WorkItem) => string,
  marked: ReadonlySet<WorkItem>,
  selected?: WorkItem,
) {
  const labels = new Map<
    WorkItem,
    { text: string; left?: number; width?: number; before?: boolean }
  >();
  const spans = items
    .map((item) => {
      const start = pos(item.start ?? item.end) * width;
      const end = pos(item.end) * width;
      const radius = marked.has(item) ? 11 : 0;
      const text = caption(item);
      const pixels = labelWidth(text);
      if (text && end - start >= pixels + 6 + (radius ? 5 : 0)) labels.set(item, { text });
      return { item, start: Math.min(start, end - radius), end: end + radius, text, pixels };
    })
    .sort((a, b) => a.start - b.start);
  let edge = 0;
  const gaps = spans.map((span) => {
    const gap = { left: edge, right: span.start };
    edge = Math.max(edge, span.end);
    return gap;
  });
  gaps.push({ left: edge, right: width });
  const order = spans.map((_, i) => i).reverse();
  const selectedIndex = spans.findIndex((span) => span.item === selected);
  if (selectedIndex >= 0) {
    order.splice(order.indexOf(selectedIndex), 1);
    order.unshift(selectedIndex);
  }
  for (const i of order) {
    const span = spans[i]!;
    if (labels.has(span.item) || !span.text) continue;
    const right = gaps[i + 1]!,
      left = gaps[i]!;
    const after =
      right.left === span.end ? right.right - right.left - (right.right === width ? 7 : 14) : 0;
    const before = left.right - left.left - (left.left === 0 ? 7 : 14);
    const desired = span.pixels + 4;
    const useLeft = after < desired && before > after;
    const room = Math.min(desired, useLeft ? before : after);
    if (room < desired) continue;
    const x = useLeft ? left.right - room - 7 : right.left + 7;
    if (useLeft) left.right = x;
    else right.left = x + room;
    labels.set(span.item, { text: span.text, left: x, width: room, before: useLeft });
  }
  return labels;
}

export function workWindow(time: number, scale: WorkScale) {
  const floor = new Date(time);
  floor.setMinutes(0, 0, 0);
  if (scale === "day") {
    floor.setHours(0);
    floor.setDate(floor.getDate() - floor.getDay() + 1 - (floor.getDay() === 0 ? 7 : 0) - 21);
    const ticks = Array.from({ length: 29 }, (_, i) => {
      const d = new Date(floor);
      return d.setDate(d.getDate() + i);
    });
    return { from: ticks[0]!, to: ticks[28]!, ticks };
  }
  const hours = scale === "hour" ? 4 : 1;
  const from = floor.getTime() - (hours - 1) * 3600000;
  const interval = scale === "hour" ? 1800000 : 300000;
  return {
    from,
    to: from + hours * 3600000,
    ticks: Array.from({ length: scale === "hour" ? 9 : 13 }, (_, i) => from + i * interval),
  };
}
export function laneGroups(
  items: readonly WorkItem[],
  pos: (time: number) => number,
  width: number,
) {
  const groups: WorkItem[][] = [];
  for (const item of items) {
    const last = groups.at(-1);
    if (last && (pos(item.end) - pos(last[0]!.end)) * width < 18) last.push(item);
    else groups.push([item]);
  }
  return groups;
}
