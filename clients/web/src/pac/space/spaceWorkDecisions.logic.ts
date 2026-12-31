import {
  MAX_WORK_FOLLOWUPS,
  appendWorkRequest,
  isWorkStatus,
  isWorkConfirmation,
  isWorkPlaceholder,
  type WorkSummaryRequest,
} from "@t3tools/pac-contracts";
import type { SpaceEvent, SpaceOverview, SpaceRecords, WorkTurn } from "./spaceOverview.types";
import { workPeriod } from "./spaceWorkPeriod.logic";
import { workSnapshot, type WorkSnapshot } from "./spaceWorkTree.logic";
import { turnKey } from "./spaceTimeline.logic";
import { workAction, workDecisions } from "./spaceWorkSummary.logic";

export interface WorkDecision {
  start: number;
  end: number;
  quotes: string[];
  session?: string;
  localSummary?: string;
  models?: readonly string[];
  keys: Set<string>;
}

function sessionOf(event: SpaceEvent) {
  return event.nodeIds.find((id) => id.startsWith("session:"));
}

function runKey(turn: WorkTurn) {
  return JSON.stringify([turn.sessionId, turn.runId]);
}

// Only human messages create stops. A short assent needs a proposal
// from the same conversation, or evidence that it actually started work.
function decisionText(message: SpaceEvent, turn: WorkTurn | undefined, prior?: WorkTurn) {
  const text = (message.body ?? message.title).trim();
  if (
    !text ||
    isWorkStatus(text) ||
    /(?:api[ _-]?key|token|password|密钥|密码|验证码)\s*[:：=]|(?:sk-|ghp_|Bearer )\S{10,}|^# AGENTS\.md|^<\w|\x60\x60\x60/iu.test(
      text,
    )
  )
    return;
  const line = text.replace(/^[\s，,]+|[。.!！\s]+$/gu, "");
  const acted = !!(
    turn?.edits ||
    turn?.createdFiles?.length ||
    turn?.deliveredFiles?.length ||
    turn?.changedPaths?.length ||
    turn?.steps?.length ||
    turn?.searches
  );
  if (/^(?:对的?|是的?|好[的啊]?|行|可以|没问题|ok(?:ay)?|yes|sure)$/iu.test(line)) {
    if (
      acted ||
      prior?.replies.some((reply) =>
        /请确认|是否|需要我|要我|这样.*[吗？]|可以吗|同意吗|should I|shall I|proceed\?/iu.test(
          reply,
        ),
      )
    )
      return text;
    return;
  }
  if (/^(?:谢谢|收到|明白了?|了解了?|知道了|辛苦了|好的谢谢|thanks?|got it)$/iu.test(line)) return;
  if (workDecisions(text).length) return text;
  const request =
    /^(?:请|帮我|麻烦|能不能|能否|可以帮|可不可以|please |can you |could you )/iu.test(line);
  if (!request && /(?:[吗呢么]|[?？]|怎么样|什么情况|到哪了|好了没|多久|为什么.*)$/u.test(line))
    return;
  if (
    /^(?:[a-d]|[1-9])$/iu.test(line) &&
    prior?.replies.some((reply) => /选|方案|option|choose/iu.test(reply))
  )
    return text;
  if (
    workAction(
      text.match(
        /(?:^|[。；\n])\s*(?:目标|目的|需求|goal|objective)\s*[:：]\s*([^。；\n]+)/iu,
      )?.[1] ?? text,
    )
  )
    return text;
  const clauses = line
    .split(/[。！？!?；;，,\n]/u)
    .map((part) =>
      part
        .trim()
        .replace(
          /^(?:请|麻烦|帮我|给我|你|先|再|还是|那就|直接|我想要?|我要|我需要|能不能|能否|可以|please\s+|(?:can|could) you\s+)+/iu,
          "",
        ),
    );
  for (const part of clauses) {
    if (
      !part ||
      /^(?:为什么|怎么|如何|什么|哪|是否|能否解释|解释|说说|讲讲|看看进度|进度|现在到|还有多久|好了吗|用了什么|用的是什么|确认一下进度|why\b|how\b|what\b|explain\b|status\b)/iu.test(
        part,
      )
    )
      continue;
    if (
      workAction(part.replace(/吧$/u, "")) ||
      /^(?:把|将).+(?:复制|保存|放到|发到|移到|换|删|改|做|加|转|导出|合并|拆分|调整|去掉|移除|放在|挪到)/u.test(
        part,
      ) ||
      /^(?:做|研究|尝试|试试|加上|增加|添加|帮忙|打开|关闭|发布|上线|回滚|撤回|启动|重做|重新|推进|执行|完成|写|画|搭建|开发|查一下|找一下|改下|改掉|采用|同意|拒绝|决定用|确定用|确认用|照.+做|(?:make|write|design|research|generate|send|copy|move|delete|export|start|continue|change|set|save)\b)/iu.test(
        part,
      ) ||
      /^(?:选(?:择)?|用|就用|改用|换成|改成|改为|保留|取消|不要|不做|去掉|删除|删掉|回退|撤销|停止|暂停|按.+(?:做|来|走|执行|推进)|开始|继续(?:做|执行|实现|推进|吧)?$|确认|同意|通过$|定稿|就这样|这样吧|第[一二三四五六七八九十\d]+[个项版种套]|方案\s*[a-z\d一二三四五]|(?:use|choose|switch to|keep|remove|cancel|stop|proceed|go ahead|go with|approve|implement|ship|deploy|revert)\b)/iu.test(
        part,
      ) ||
      /(?:改成|改为|换成|改一下|要根据|要按照|只放|只显示|上面放|下面放|不要再|需要改|必须|做一个|帮我|给我)/u.test(
        part,
      )
    )
      return text;
  }
  if (
    acted &&
    !/[?？]|为什么|怎么样|怎么了|解释|进度|完成了?吗|^(?:why|what|how|when|explain)\b/iu.test(line)
  )
    return text;
  return;
}

// Keep the time the user spoke separate from the last result of their choice.
// Project notes have no run identity, so never claim a nearby run as their work.
export function decisionClock(
  overview: SpaceOverview,
  records: readonly SpaceEvent[],
  stop: number | null,
) {
  return decisionBase(overview, records)(overview, stop);
}

// Reading every prompt and recap is the slow part and does not depend on the stop.
// Hold on to the returned function while the ruler moves, and pass it the overview these same
// records came from.
export function decisionBase(overview: SpaceRecords, records: readonly SpaceEvent[]) {
  const nodes = new Map(overview.nodes.map((node) => [node.id, node]));
  const turns = new Map(overview.workTurns?.map((turn) => [runKey(turn), turn]));
  const byTime = new Map<number, WorkDecision>();
  const bySession = new Map<string, WorkDecision[]>();
  const owners = new Map<string, WorkDecision>();
  const previous = new Map<string, WorkTurn>();
  const choices: SpaceEvent[] = [];
  const messages = [
    ...(overview.quotes ?? []),
    ...overview.events.filter((event) => event.id.startsWith("note:")),
  ]
    .filter((event) => Number.isFinite(Date.parse(event.date)))
    .sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
  for (const message of messages) {
    const session = sessionOf(message);
    if (session && nodes.get(session)?.subagent) continue;
    const key = turnKey(message) ?? message.id;
    const turn = turns.get(key);
    const time = Date.parse(message.date);
    const history = session ? (bySession.get(session) ?? []) : [];
    const prior = session ? previous.get(session) : undefined;
    const text = decisionText(
      message,
      turn,
      prior && Date.parse(prior.date) <= time ? prior : undefined,
    );
    if (session) {
      if (turn) previous.set(session, turn);
      else previous.delete(session);
    }
    if (text) {
      choices.push(message);
      const decision: WorkDecision = byTime.get(time) ?? {
        start: time,
        end: time,
        quotes: [],
        keys: new Set(),
        ...(session && { session }),
      };
      if (!decision.quotes.includes(text)) decision.quotes.push(text);
      byTime.set(time, decision);
      if (session) {
        history.push(decision);
        bySession.set(session, history);
      }
      owners.set(key, decision);
    } else if (history.length && !owners.has(key)) {
      owners.set(key, history[history.length - 1]!);
    }
  }
  function ownerAt(id: string, time: number) {
    let session = nodes.get(id);
    const visited = new Set<string>();
    while (session?.subagent && session.parentSessionId && !visited.has(session.id)) {
      visited.add(session.id);
      session = nodes.get(session.parentSessionId);
    }
    return bySession.get(session?.id ?? id)?.findLast((item) => item.start <= time);
  }
  function assign(key: string, owner: WorkDecision | undefined, time: number) {
    if (!owner || !Number.isFinite(time) || time < owner.start) return;
    owners.set(key, owner);
    owner.keys.add(key);
    owner.end = Math.max(owner.end, time);
  }
  for (const [key, turn] of turns) {
    const time = Date.parse(turn.date);
    const owner = owners.get(key) ?? ownerAt(turn.sessionId, turn.startedAt ?? time);
    assign(key, owner, time);
    for (const file of turn.createdFiles ?? []) assign(key, owner, file.at);
  }
  for (const event of [...overview.events, ...records]) {
    const run = turnKey(event);
    const key = run ?? event.id;
    const session = sessionOf(event);
    const time = Date.parse(event.date);
    // Do not infer authorship of unlinked files from their timestamps.
    const owner =
      owners.get(key) ?? (session && !turns.has(key) && run ? ownerAt(session, time) : undefined);
    assign(key, owner, time);
  }
  // A decision partitions the work even while it is pending. Only put it on
  // the ruler once that work has a displayable recap or a delivered file.
  // Group once so each period only scans its own runs and retained versions.
  const groups = new Map<
    WorkDecision,
    { events: SpaceEvent[]; workTurns: WorkTurn[]; rows: WorkSnapshot["work"] }
  >();
  for (const decision of byTime.values()) {
    if (decision.keys.size) groups.set(decision, { events: [], workTurns: [], rows: [] });
  }
  function group(key: string) {
    const owner = owners.get(key);
    return owner && groups.get(owner);
  }
  if (groups.size) {
    for (const [key, turn] of turns) group(key)?.workTurns.push(turn);
    for (const event of overview.events) group(turnKey(event) ?? event.id)?.events.push(event);
    for (const row of workSnapshot(overview, records, null, true).work)
      group(row.key)?.rows.push(row);
  }
  const captions = new Map<number, string>();
  for (const [decision, { events, workTurns, rows }] of groups) {
    const period = workPeriod(
      { ...overview, events, workTurns },
      nodes,
      rows,
      [],
      decision.end,
      decision,
    );
    if (!period?.summary?.trim()) continue;
    const models = new Set(
      period.models.flatMap(({ model }) => model.split(" / ").map((name) => name.trim())),
    );
    if (models.size) decision.models = [...models];
    decision.localSummary = period.summary;
    captions.set(decision.start, decision.quotes.join(" · "));
  }
  const moments = [...captions.keys()];
  return (overview: SpaceOverview, stop: number | null) => {
    const at =
      stop === null ? null : (moments.findLast((time) => time <= stop) ?? moments[0] ?? null);
    const selectedTime = at ?? moments.at(-1);
    const selected = selectedTime === undefined ? undefined : byTime.get(selectedTime);
    const cutoff = at === null ? null : (selected?.end ?? null);
    const visible = (event: SpaceEvent) => {
      if (at === null) return true;
      const owner = owners.get(turnKey(event) ?? event.id);
      return owner ? owner.start <= at : Date.parse(event.date) <= at;
    };
    // A late delivery from this decision can arrive after another session's
    // next decision. Exclude that later branch even if its run finished first.
    const project: SpaceOverview =
      at === null
        ? overview
        : {
            ...overview,
            events: overview.events.filter(visible),
            quotes: (overview.quotes ?? []).filter((message) => Date.parse(message.date) <= at),
            workTurns: (overview.workTurns ?? []).filter(
              (turn) => (owners.get(runKey(turn))?.start ?? Date.parse(turn.date)) <= at,
            ),
            nodes: overview.nodes.filter(
              (node) =>
                !node.sessionCreatedAt ||
                Date.parse(node.sessionCreatedAt) <= at ||
                bySession.get(node.id)?.some((item) => item.start <= at) ||
                (node.subagent &&
                  ownerAt(node.id, Date.parse(node.sessionCreatedAt))?.start === at),
            ),
          };
    return {
      moments,
      byTime,
      captions,
      at,
      cutoff,
      selected,
      choices: at === null ? choices : choices.filter((event) => Date.parse(event.date) <= at),
      project,
      records: at === null ? records : records.filter(visible),
    };
  };
}

// A decision can span multiple replies. Keep the originating user request first,
// even if a follow-up or a delegated run delivered the newest result.
export function periodIntent(
  project: SpaceOverview,
  decision: WorkDecision | undefined,
  fallback: SpaceEvent | undefined,
) {
  const session = decision?.session ?? (fallback && sessionOf(fallback));
  const cutoff = decision?.start ?? (fallback && Date.parse(fallback.date));
  const turns =
    project.workTurns
      ?.filter((turn) => turn.sessionId === session && decision?.keys.has(runKey(turn)))
      .sort((a, b) => (a.startedAt ?? Date.parse(a.date)) - (b.startedAt ?? Date.parse(b.date))) ??
    [];
  const messages =
    cutoff !== undefined && session
      ? (project.quotes
          ?.filter((q) => sessionOf(q) === session && q.runId && Date.parse(q.date) <= cutoff)
          .sort((a, b) => Date.parse(b.date) - Date.parse(a.date)) ?? [])
      : [];
  const origin = decision && messages.find((q) => Date.parse(q.date) === decision.start);
  // A prompt recovered from before the window supplies intent, not evidence
  // of execution. Anchor the summary to a run actually present in this period.
  const runId =
    turns.find((t) => t.runId === origin?.runId)?.runId ??
    turns[0]?.runId ??
    origin?.runId ??
    fallback?.runId ??
    fallback?.output?.source?.runId;
  const turn = project.workTurns?.find((row) => row.sessionId === session && row.runId === runId);
  const quote = origin ?? messages.find((m) => m.runId === runId);
  const raw = decision?.quotes[0] ?? quote?.body ?? quote?.title ?? turn?.request;
  const history = [...(quote?.requests ?? [])];
  if (!history.length) {
    for (const message of messages.toReversed())
      appendWorkRequest(history, message.body ?? message.title);
    if (raw) appendWorkRequest(history, raw);
  }
  const prior =
    raw && isWorkConfirmation(raw)
      ? messages.find((q) => q.runId !== runId && !isWorkPlaceholder(q.body ?? q.title))
      : undefined;
  const label = project.nodes.find((n) => n.id === session)?.label;
  let request: Omit<WorkSummaryRequest, "at"> | undefined;
  if (session && runId) {
    const followupRunIds = turns
      .filter((t) => t.runId !== runId && !t.replay)
      .slice(-MAX_WORK_FOLLOWUPS)
      .map((t) => t.runId);
    request = {
      threadId: session.slice("session:".length),
      runId,
      ...(origin?.messageId && { goalMessageId: origin.messageId }),
      ...(prior?.runId && { contextRunId: prior.runId }),
      ...(followupRunIds.length && { followupRunIds }),
    };
  }
  return {
    session,
    request,
    history,
    label,
    raw,
    commit: fallback?.id.startsWith("git:") ? fallback.title : undefined,
  };
}

/** What the work tree and its ruler show. Unchanged records keep the same timeline. */
export interface WorkTimeline {
  readonly records: readonly SpaceEvent[];
  readonly clockAt: ReturnType<typeof decisionBase>;
}
