import { isWorkPlaceholder } from "@t3tools/pac-contracts";
import { msg } from "gt-react";
import { getActiveLocale, m } from "../messages";
import type { SpaceEvent } from "./spaceOverview.types";

export interface WorkEvidence {
  request?: string | undefined;
  steps?: readonly string[] | undefined;
  replies: readonly string[];
  searches?: number | undefined;
  edits?: number | undefined;
}

// A project recap is a separate view of the evidence. Never rewrite the messages
// available from the session or use a request as proof that something happened.
const path =
  /(?:https?:\/\/|file:\/\/|(?:^|[\s（(\x60：:]|[\u4e00-\u9fff])(?:[A-Za-z]:[\\/]|~?\/[^/\s]|\.\.?\/)|[\w.-]+\/[\w.-]+\/)|(?:路径|文件位置|下载地址|原文件还在)/iu;
const delivery =
  /(?:已(?:经)?|成功|刚刚)(?:把|将)?.{0,38}?(?:放到|放在|存到|保存到|复制到|拷贝到|传到|下载到|移到|同步到|发到)/u;
const metric =
  /\d+(?:\.\d+)?\s*(?:%|％|条|组|个|项|次|份|页|道|张|种|款|轮|秒|分钟|小时|版|家|人|段|篇|场|行|tests?\b|results?\b|pages?\b|sources?\b)/iu;
const result =
  /通过|失败|未能|仍未|尚未|没有|异常|受阻|完成|核对|确认|发现|修复|新增|更新|移除|调整|对比|改为|生成|整理|提取|导出|收录|覆盖|占比|检索|统计|验证|分析|保留|去重|\b(?:passed|failed|fixed|found|verified|updated|added|tested|reviewed|removed|completed|blocked|exported)\b/iu;
const unfinished =
  /失败|未能|仍未|尚未|没有完成|未完成|受阻|取消|未通过|未验证|\b(?:failed|blocked|not yet|could not)\b/iu;
const chatter =
  /^(?:好的?[，,！!。]|没问题|收到|当然|可以[，。]|已搞定|已处理[。！]|接下来|下一步|如果|是否|需要我|要不要|你可以|你只需|建议|(?:我|我们)会|会(?:先|再|继续|在|把|按|对)|(?:我|我们)?(?:准备|打算|计划|预计|接着|先来|将要|将对|将用|待完成|需要|请先|请把|请用|拟用)|(?:I|We|You|Done|Sure|Here|Let me|Next|If you)\b)/iu;

function clean(value: string) {
  return value
    .replace(/^\s*(?:[-*#>]+|\d+(?:\.\s|、))\s*/u, "")
    .replaceAll("**", "")
    .replace(/^Done[.!:, ]+(?=(?:I|We) )/iu, "")
    .replace(/\x60([^\x60]+)\x60/gu, "$1")
    .replace(
      /^(?:I|We) (added|fixed|tested|reviewed|updated|removed|completed|verified|exported)\b/iu,
      (_, verb: string) => verb.charAt(0).toUpperCase() + verb.slice(1),
    )
    .replace(/\s+/gu, " ")
    .trim();
}

function usable(value: string, min = 4) {
  return (
    value.length >= min &&
    value.length <= 100 &&
    !path.test(value) &&
    !/[{}<>|]|\x60\x60|(?:\.\.\.|…|[?？:：])$/u.test(value) &&
    !/(?:API[ _-]?KEY|token|password|密钥|密码|验证码)\s*[:：=]|(?:sk-|ghp_|Bearer )\S{10,}/iu.test(
      value,
    )
  );
}

// A file delivery may be the only result. Show the useful part of that
// sentence without exposing a device path or repeating the whole reply.
export function deliverySummary(reply: string, paths: readonly string[]) {
  const sentences = reply.split(/(?<=[。！？!])|(?<=\.)\s+|[\n；]/u);
  for (const file of paths) {
    const name = file.split(/[\\/]/u).at(-1);
    if (!name) continue;
    for (const sentence of sentences) {
      if (!sentence.includes(file)) continue;
      const line = clean(sentence.replaceAll(file, name));
      if (
        usable(line) &&
        !unfinished.test(line) &&
        !chatter.test(line) &&
        !/[?？]/u.test(line) &&
        /保存|转录|导出|写入|生成|已放|已复制|\b(?:saved|exported|created|copied)\b/iu.test(line)
      )
        return line;
    }
  }
  return;
}

function goal(request: string | undefined) {
  if (!request || /<\/?[a-z_-]+|^# |\x60\x60\x60/iu.test(request)) return;
  const line = clean(request.split(/[。？！!?\n]/u)[0] ?? "")
    .replace(/^(?:麻烦|请|你|先|再|能不能|可以|帮我|给我|我想|我需要|一下|[，,\s])+/u, "")
    .replace(/^(把|将)[你我][^，。]{4,18}?的(?=.{6,})/u, "$1")
    .replace(/^(把|将)[你我](?:的)?/u, "$1")
    .replace(/(?:就行了|就好了|就可以了).*$/u, "")
    .replace(/^(\p{Script=Han}{2})一下/u, "$1")
    .replace(/(?:一下|吧|呢|吗)$/u, "");
  if (!usable(line) || line.length > 32 || /^(?:这个|那个|这样|继续|看看|对的)|[你我]/u.test(line))
    return;
  return line;
}

function shingles(text: string) {
  const value = text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
  return new Set(Array.from(value, (_, i) => value.slice(i, i + 2)).slice(0, -1));
}

// Only used when there is no usable server result. Keep the user's wording
// and chronology. A session name alone cannot establish an earlier goal.
type Intent = ReturnType<typeof import("./spaceWorkDecisions.logic").periodIntent> & {
  preview?: boolean;
};
function recordedGoal(intent: Intent, local: string | undefined) {
  const { history, label, raw, commit } = intent;
  const first = history[0];
  if (!first) return commit;
  const subject = label && !isWorkPlaceholder(label) ? workSubject(label) : undefined;
  const intro = first.split(/\n\s*\n/u)[0] ?? "";
  const explicit = intro.match(
    /(?:^|[。；\n])\s*(?:目标|目的|需求|goal|objective)\s*[:：]\s*([^。；\n]+)/iu,
  )?.[1];
  const lead = (explicit ?? intro).split(/[。？！!?；;\n]/u)[0] ?? "";
  const clauses = lead
    .split(/[，,]/u)
    .map(goal)
    .filter((s): s is string => !!s);
  const question =
    /^(?:目前|现在)?(?:有什么|有哪些|有没有|如何|怎么|为什么|能不能|能否|是否|what\b|how\b|why\b|can\b|is\b)|^.{1,14}(?:有什么|有哪些|有没有|能不能)/iu;
  const original =
    clauses.find((part) => actionVerb.test(part)) ?? clauses.find((part) => !question.test(part));
  const current = goal(raw?.split(/[，,]/u)[0]);
  const capability =
    !original &&
    (lead.match(/(?:用来|用于|支持|能够)([^，。？！,!?\s]{2,16}?)(?:的|[，。？！,!?]|$)/u)?.[1] ??
      lead.match(/^(?:目前|现在)?([^，。？！,!?\s]{2,12}?)(?:有什么|有没有|能不能)/u)?.[1]);
  if (capability) {
    const later = history.slice(1).flatMap((row) => row.split(/[，,。！？!?；;\n]/u));
    const object = later
      .map(
        (part) =>
          part.match(
            /^(?!.*(?:不用|不要|不做)).*?(?:做|开发|搭建|创建|设计|制作)一?[款个套]\s*([^\s]{2,16}?)(?:的\s*[a-z]+)?(?:就可以|\s|$)/iu,
          )?.[1],
      )
      .find((part) => part && !/^(?:自己|这个|那个)/u.test(part));
    if (
      object &&
      !later.some(
        (part) =>
          /(?:不要|取消|放弃|不做)/u.test(part) &&
          (part.includes(object) || part.includes(capability)),
      )
    )
      return "开发支持" + capability + "的" + object;
  }
  // A bounded window may begin with a follow-up. Prefer the session
  // subject only if this period's work corroborates it.
  const corroborated = () =>
    subject &&
    local &&
    !question.test(subject) &&
    [...shingles(subject)].some((term) => local.includes(term));
  if (intent.preview && original && !actionVerb.test(original) && corroborated()) return subject;
  if (original) return original;
  // An exploratory question can precede the first actual assignment.
  // Use a recorded action, or a subject corroborated by this period's output.
  for (const request of history.slice(1)) {
    const action = goal(request.split(/[，,]/u)[0]);
    if (action && !question.test(action) && actionVerb.test(action)) return action;
  }
  if (corroborated()) return subject;
  return workAction(current);
}

function recordedTitle(intent: Intent, local: string | undefined) {
  const base = recordedGoal(intent, local);
  const current = goal(intent.raw?.split(/[，,]/u)[0]);
  if (!current || isWorkPlaceholder(current)) return base;
  const deliverable = current.match(
    /^(?:做|写|制作|生成|创建|出|准备|画)?一[个份套张款本段封版]\s*(.+)$/u,
  )?.[1];
  const subject =
    intent.label && !isWorkPlaceholder(intent.label) ? workSubject(intent.label) : undefined;
  const compact = (value: string) => value.replace(/\s/gu, "").toLowerCase();
  if (deliverable && subject && compact(subject).includes(compact(deliverable))) return subject;
  // Preserve an explicit change in what should be delivered. Leave procedural
  // follow-ups and requests for status out of the title.
  const change =
    deliverable ??
    (/^(?:转成|转换为|导出为|翻译成|翻译为|整理成|改写成|汇总成|输出为|生成|导出|export as |convert to |translate into ).{2,16}$/iu.test(
      current,
    )
      ? current
      : undefined);
  if (!base || !change || base === current || compact(base).includes(compact(change))) return base;
  const title = base + " · " + change;
  return title.length <= 40 ? title : base;
}

export function periodRecap(
  intent: Intent,
  summary: { title: string; body: string } | undefined,
  local: string | undefined,
) {
  return summary
    ? { title: summary.title, body: summary.body }
    : { title: recordedTitle(intent, local), body: local };
}

// A goal can name work but can never stand in for its outcome. In particular,
// don't turn a question into a statement by stripping the question mark.
const actionVerb =
  /^(?:研究|整理|分析|核对|对比|对照|调研|检索|检查|验证|设计|制作|生成|修改|优化|导出|翻译|测试|统计|修复|提取|汇总|评估|更新|重构|调整|下载|新增|移除|安装|配置|压缩|转写|复核|审核|校对|核验|预处理|筛选|查找|拆解|补查|切分|加载|复测|准备|保存|绘制|合并|对齐|排查|运行|编写|实现|创建|建立|复制|清理|部署|构建|总结|撰写|(?:run|test|verify|fix|add|review|create|update|compare|check|build|generate|export)\b)/iu;

export function workSubject(value: string) {
  const text = clean(value).replace(/[。.]$/u, "");
  if (
    text.length > 60 ||
    !usable(text, 2) ||
    chatter.test(text) ||
    delivery.test(text) ||
    /[，。！？；,;!?…「」]|\.\.|^(?:就|能否|如何|为什么|怎么|你|我|请|帮|AGENTS\.md\b)|(?:吗|呢|吧|啊)$|\b(?:please|can you|could you|should we)\b/iu.test(
      text,
    )
  )
    return;
  return text;
}

export function workAction(value: string | undefined) {
  if (!value || /[?？]|^(?:#|<)|[吗呢吧啊]$|\n/u.test(value)) return;
  const task = workSubject(goal(value) ?? value);
  if (
    task &&
    (actionVerb.test(task) ||
      /(?:验证|检查|准备|转写|测试|分析|核验|核对|调研|对照|对比|评估|回测|校对|修复|报告|方案|设计|实验|汇总)$/u.test(
        task,
      ))
  )
    return task;
}

// A report field is not a fact. Only its value can describe work, and
// an empty exception field must not count as a failed task.
const reportField = /^([\p{L}\p{N} _-]{1,32})\s*(?:：|:(?!\d))\s*(.*)$/u;
const emptyAnswer =
  /^(?:无|没有|暂无|无遗漏|无失败|全部完成|均已完成|已完成|已处理|已解决|完成|成功|none|done|n\/a)[。.!！]?$/iu;
const meta =
  /^(?:(?:你|用户)(?:没有|未)(?:另行?|另外)?(?:给|提供|指定)|(?:使用|采用|沿用|按)(?:了)?默认|(?:任务|执行|处理)?状态[：:]|(?:我|我们)(?:将|会|计划|预计|准备|打算)|计划(?:中|于)|预计|打算|(?:you (?:did not|didn't) provide|using default|I will)\b)/iu;

function reportFact(line: string) {
  if (/^(?:正在|即将|稍后|完成后)|(?:完成|结束)后(?:立刻|马上|会|再)/u.test(line)) return "";
  if (!usable(line) || /[?？]/u.test(line) || meta.test(line) || emptyAnswer.test(line)) return "";
  // A compatibility requirement or a hypothetical consequence isn't work performed.
  if (
    /^(?:系统|设备|环境)?(?:要求|需要|要|需)\s*(?:macOS|Windows|iOS|Android|Linux|Ubuntu)\b|只会(?:使|让|导致)|什么(?:用|作用)都没有|^(?:就算|即使|第一次打开时|首次打开时)/iu.test(
      line,
    )
  )
    return "";
  const field = line.match(reportField);
  if (!field) return line;
  const [, label, value] = field;
  if (!label || !value || emptyAnswer.test(value) || meta.test(value)) return "";
  if (unfinished.test(label)) return unfinished.test(value) ? value : "未完成" + value;
  // Counts and configuration values do not become actions when a form
  // labels them as completed. Keep independently meaningful statements.
  return result.test(value) || actionVerb.test(value) || /[了过]\S+/u.test(value) ? value : "";
}

export function isWorkReceipt(text: string) {
  return text
    .split(/(?<=[。！？])|\n/u)
    .map(clean)
    .some((line) => reportField.test(line) || meta.test(line) || emptyAnswer.test(line));
}

// Prefer the more informative of two near-identical statements. Never
// collapse contrary claims, unresolved issues or conflicting measurements.
function distinctFacts(input: readonly string[]) {
  if (input.length < 2) return input;
  const facts: { line: string; terms: Set<string>; numbers: string[] }[] = [];
  for (const line of new Set(input)) {
    const terms = shingles(line);
    const numbers: string[] = line.match(/\d+(?:\.\d+)?/gu) ?? [];
    const candidate = { line, terms, numbers };
    const index = facts.findIndex((previous) => {
      if (
        unfinished.test(line) ||
        unfinished.test(previous.line) ||
        /未|没|不|无|\b(?:no|not)\b/iu.test(line + " " + previous.line)
      )
        return false;
      const [short, long] =
        terms.size < previous.terms.size ? [candidate, previous] : [previous, candidate];
      if (short.terms.size < 8 || !short.numbers.every((n) => long.numbers.includes(n)))
        return false;
      const shared = [...short.terms].filter((t) => long.terms.has(t)).length;
      // Two or more matching measures provide additional independent anchors.
      const coverage = shared / short.terms.size;
      return coverage >= 0.85 || (new Set(short.numbers).size >= 2 && coverage >= 0.6);
    });
    if (index < 0) facts.push(candidate);
    else if (terms.size > facts[index]!.terms.size) facts[index] = candidate;
  }
  return facts.map((fact) => fact.line);
}

export function recapSentences(input: readonly string[], limit: number) {
  const sentences = distinctFacts(input);
  const selected = new Set<string>();
  const delivered = sentences.findLast((s) =>
    /^(?:制作|生成|导出|交付|打包|发布)了?[^。]{1,40}(?:包|文件|报告|表格|文档|清单|应用|版本)(?: [\w.-]+)?[。.]?$/u.test(
      s,
    ),
  );
  const verified = sentences.findLast(
    (s) => s.length > 6 && /(?:检查|测试|验证|核对)过[，,]|(?:验证|测试|检查)通过/u.test(s),
  );
  const action = sentences.find(
    (s) => !unfinished.test(s) && (actionVerb.test(s) || /(?:把|将).+|[\p{L}]{2,}了[^。]/u.test(s)),
  );
  const issue = sentences.find((s) => unfinished.test(s));
  if (issue) selected.add(issue);
  const findings = sentences.filter((s) => metric.test(s) && result.test(s));
  for (const fact of [delivered, verified, ...findings, action]) {
    if (fact && selected.size < limit) selected.add(fact);
  }
  const outcome = sentences.findLast((s) => !selected.has(s) && result.test(s));
  if (outcome && selected.size < limit) selected.add(outcome);
  for (const sentence of sentences) {
    if (selected.size >= limit) break;
    selected.add(sentence);
  }
  return [...new Set(sentences)].filter((s) => selected.has(s));
}

// Immutable session projections survive changes of the timeline cursor.
// Keep at most one summary per view and release it with the turn.
type Recap = ReturnType<typeof extractSummary>;
const turnSummaries = new WeakMap<
  WorkEvidence,
  Partial<Record<"history" | "table", { title: string; locale: string; recap: Recap }>>
>();

export function summarizeWork(
  title: string,
  evidence: WorkEvidence,
  view: "history" | "table" = "history",
) {
  const locale = getActiveLocale();
  if (!("runId" in evidence)) return extractSummary(title, evidence, view, locale);
  const entries = turnSummaries.get(evidence) ?? {};
  const cached = entries[view];
  if (cached?.title === title && cached.locale === locale) return cached.recap;
  const recap = extractSummary(title, evidence, view, locale);
  entries[view] = { title, locale, recap };
  turnSummaries.set(evidence, entries);
  return recap;
}

// Extract complete statements, including caveats, instead of taking the opening
// characters of a chat response. Counts stay attached to their original units.
function extractSummary(
  title: string,
  evidence: WorkEvidence,
  view: "history" | "table",
  locale: string,
) {
  const request = goal(evidence.request);
  const steps = [
    ...new Set(
      (evidence.steps ?? [])
        .map(clean)
        .filter((s) => usable(s) && s.length <= 36 && !chatter.test(s) && !delivery.test(s)),
    ),
  ];
  const sentences = evidence.replies.flatMap((text) => {
    const lines = text
      .replace(/\x60\x60\x60[\s\S]*?(?:\x60\x60\x60|$)/gu, "\n")
      .split(/(?<=[。！？!])|(?<=\.)\s+|[\n；]/u)
      .map(clean);
    // A delivery heading may be followed by the file location. Use only an
    // unambiguous basename from that same reply, never a path or the next run.
    return lines.map((line, i) => {
      if (
        !/^(?:我|我们)?(?:已经|已)(?:帮你|给你)?(?:打好|做好|生成|制作|导出|写好)(?:了)?(?:一[个份套张])?[^。！？\s]{2,20}$/u.test(
          line,
        )
      )
        return line;
      const location = lines.slice(i + 1, i + 4).find(Boolean);
      if (!location || !/^(?:文件|位置|路径|下载|附件)/u.test(location)) return line;
      const names = new Set(location.match(/[\w-][\w.-]{0,48}\.[a-z][a-z0-9]{1,7}\b/giu));
      const name = names.values().next().value;
      return name && names.size === 1 && usable(name) ? line + " " + name : line;
    });
  });
  const candidates = [
    ...new Set(
      sentences
        .map(reportFact)
        .map((line) =>
          line
            .replace(
              /^(?:我|我们)(?:已经|已)(?:帮你|给你)?(?:打好|做好|做完)(?:了)?(?:一[个份套张])?(?=\p{L})/u,
              "制作了",
            )
            .replace(/^我(?=.{0,8}(?:检查|测试|验证)过)/u, "")
            .replace(
              /^(?:我|我们)?(?:已经|已)?用([^，。]{1,12})测了(?:一遍|一次|一轮)/u,
              "完成$1测试",
            ),
        )
        .filter(
          (s) =>
            usable(s) &&
            !chatter.test(s) &&
            !delivery.test(s) &&
            !/^项目目录|^(?:报告|文件)?(?:已经|已)?(?:放在|保存在|写入|请查收)|^(?:下载|打开|查看)(?:报告|文件|附件)|原件|原文件/u.test(
              s,
            ),
        )
        .map((s) =>
          s
            .replace(
              /^(?:我|我们)(?=已|共|用|对|在|把|将|完成|核对|统计|验证|修复|整理|发现|检查)/u,
              "",
            )
            .replace(/^(?:已经|已)(?=完成|更新|调整|修复|整理|核对|生成|验证|导出)/u, ""),
        )
        .filter(
          (s) =>
            !/[我您]|请问|请确认|可以继续|\b(?:I'll|I've|we've|your)\b/iu.test(s) &&
            !/^你(?:好|要|想|需要|说|让|的)|将会|预计|计划于|待确认后/u.test(s) &&
            s !== title &&
            s !== request &&
            (view !== "table" || !/^(?:你|请|建议|可以|如果)|[?？]/u.test(s)) &&
            (result.test(s) ||
              /(?:只需|只要|可以|可)(?:直接|单独)?(?:复制|拷贝|拷到|安装|运行|启动)|(?:复制|拷贝|拷到).{1,24}(?:即可|就能|就可以)|(?:双击|打开|启动)后(?:直接|自动)?进入|(?:检查|测试|验证)过/u.test(
                s,
              ) ||
              metric.test(s) ||
              /\p{L}{2,}了[^。]/u.test(s) ||
              (view === "table" && /^\p{Script=Han}/u.test(s) && actionVerb.test(s))),
        ),
    ),
  ];
  // Keep the source wording in extracted Chinese sentences. Kanji alone do not
  // imply Chinese when the user is reading a Japanese activity report.
  const text = [title, request, ...sentences, ...steps].join("");
  const zh =
    locale !== "ja" &&
    locale !== "ko" &&
    /\p{Script=Han}/u.test(text) &&
    !/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(text);
  const cjkPunctuation = zh || locale === "ja" || locale === "zh";
  const facts = recapSentences(
    candidates.filter((s) => !/^(?:共计?|总共|合计|累计|总计)?\s*\d+\s*\p{L}{1,2}[。.]?$/u.test(s)),
    2,
  );
  const parts: string[] = [];
  const activity = steps.filter((s) => !facts.some((f) => f.includes(s))).slice(0, 2);
  const completed = () =>
    m(msg`Completed ${{ activity: new Intl.ListFormat(locale).format(activity) }}`);
  const searches = (count: number) => m(msg`Web searches completed: ${{ count }}`);
  if (view === "table") {
    // Prefer the actual finding to the boilerplate introducing a list of plan steps.
    if (activity.length && !facts.some((s) => actionVerb.test(s) || /了[^。]/u.test(s))) {
      const prefix = actionVerb.test(activity[0]!) ? "已" : "完成了";
      parts.push(zh ? prefix + activity.join("、") : completed());
    }
  } else if (activity.length)
    parts.push(zh ? "你完成了" + activity.map((s) => "「" + s + "」").join("和") : completed());
  // Use observed activity when there is no substantive result. The
  // request can supply a purpose, but cannot establish that it succeeded.
  if (!facts.length && !activity.length && !sentences.some((s) => delivery.test(s))) {
    const observed: string[] = [];
    if (evidence.searches)
      observed.push(zh ? "做了 " + evidence.searches + " 次联网检索" : searches(evidence.searches));
    if (evidence.edits)
      observed.push(
        zh
          ? "修改了 " + evidence.edits + " 个文件"
          : m(msg`Files changed: ${{ count: evidence.edits }}`),
      );
    if (observed.length) {
      const purpose = workAction(evidence.request);
      const prefix =
        zh && purpose && actionVerb.test(purpose) && /\p{Script=Han}/u.test(purpose)
          ? "为" + purpose + "，"
          : "";
      parts.push(prefix + observed.join(locale === "ja" ? "。" : cjkPunctuation ? "，" : ". "));
    }
  } else if (activity.length && !facts.length && evidence.searches) {
    parts.push(zh ? "共执行 " + evidence.searches + " 次联网检索" : searches(evidence.searches));
  }
  parts.push(...facts);
  let subject = title;
  const moved = sentences.find(
    (s) =>
      delivery.test(s) &&
      !unfinished.test(s) &&
      !/(?:将会|准备|可以|如果|未|没有|不能|不再)/u.test(s),
  );
  if (!facts.length && !activity.length && moved && zh) {
    const desktop = moved.match(/(?:Mac\s*(?:Mini|Book|Studio|Pro)?\s*(?:的)?|本机)?桌面/iu)?.[0];
    const document = moved.match(/报告|文档|图片|视频|音频|表格|文件/u)?.[0];
    if (desktop && document) {
      const action = /移到/u.test(moved)
        ? "移到"
        : /复制到|拷贝到|原文件还在/u.test(evidence.replies.join(" "))
          ? "复制到"
          : "保存到";
      const topic = title
        .replace(/\.[a-z0-9]{1,6}$/iu, "")
        .replace(/^\d{4}-\d{2}-\d{2}[-_ ]*/u, "");
      subject = topic.length <= 26 && !topic.endsWith(document) ? topic + document : topic;
      const kept = /项目目录.{0,10}原文件还在|项目目录.{0,10}保留.{0,6}原件/u.test(
        evidence.replies.join(" "),
      );
      parts.push(
        "你将" +
          document +
          action +
          (/^Mac/iu.test(desktop) ? " " : "") +
          desktop +
          (kept ? "，项目目录中保留了原件" : ""),
      );
    }
  }
  if (
    subject === title &&
    request &&
    (!moved || facts.length > 0) &&
    parts.length &&
    /^(?:整理|分析|核对|对比|调研|检索|检查|验证|设计|制作|生成|修改|优化|导出|翻译|测试|统计|修复|提取|汇总|评估|更新|重构|调整)/u.test(
      request,
    )
  )
    subject = request;
  const lines: string[] = [];
  // Keep unsuccessful checks visible even when a long plan fills the budget.
  if (parts.length > 3 || parts.join("").length > 156)
    parts.sort((a, b) => Number(unfinished.test(b)) - Number(unfinished.test(a)));
  for (const part of parts) {
    if (lines.length >= 3 || lines.join("").length + part.length > 156) continue;
    if (lines.includes(part)) continue;
    lines.push(/[。！？.!]$/u.test(part) ? part : part + (cjkPunctuation ? "。" : "."));
  }
  return { title: subject, body: lines.join(cjkPunctuation ? "" : " ") || undefined };
}

export function workTitle(event: SpaceEvent) {
  const title = clean(event.title);
  if (!path.test(title)) return title;
  return title.split(/[\\/]/u).at(-1)?.trim() ?? "";
}

// Preserve the actual choice, never a suggestion or an unaccepted plan.
export function workDecisions(text: string) {
  return text
    .replace(/```[\s\S]*?(?:```|$)/gu, "\n")
    .split(/(?<=[。！？!])|(?<=\.)\s+|\n/u)
    .map(clean)
    .filter(
      (line) =>
        usable(line) &&
        !/[?？]|是否|建议|如果|可以考虑|可能|计划|拟定|暂未|待确认|待定|尚未|还没|未决定|\b(?:might|could|would|suggest|propose|if)\b/iu.test(
          line,
        ) &&
        /^(?:(?:我们|我|你|用户|团队|项目组)?(?:已经|已|最终)?(?:决定(?!性|因素|权|依据)|选定|确定采用|确认使用|确认采用|选择了|采用了|改用|定为|敲定)|最终(?:选择|采用|保留|使用)|就用|(?:决策|决定)[：:]|(?:we|i|the team|you) (?:decided to|chose|agreed to|opted for) |decision: )/iu.test(
          line,
        ) &&
        !/^(?:已|最终)?决定[。！.]?$/u.test(line),
    );
}
