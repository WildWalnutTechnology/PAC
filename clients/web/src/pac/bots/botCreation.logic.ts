import { cronFromPlan } from "./botsPage.logic";

type FirstTaskPlan = "daily" | "weekdays" | "weekly";
export type BotFirstTask =
  | { readonly kind: "now"; readonly prompt: string }
  | { readonly kind: "schedule"; readonly prompt: string; readonly cron: string };

export interface FirstTaskChoices {
  readonly mode?: "profile" | BotFirstTask["kind"];
  readonly plan?: FirstTaskPlan;
  readonly weekday?: number;
  readonly time?: string;
}

interface FirstTaskSchedule {
  readonly plan: FirstTaskPlan;
  readonly weekday?: number;
  readonly time: string;
  readonly prompt: string;
}

function clockNumber(text: string): number {
  if (/^\d+$/.test(text)) return Number(text);
  const digits = "零一二三四五六七八九";
  const normalized = text.replace("两", "二").replace("〇", "零");
  const tens = normalized.indexOf("十");
  if (tens === -1) {
    const digit = normalized.replace(/^零(?=.)/, "");
    return digit.length === 1 ? digits.indexOf(digit) : -1;
  }
  if (tens > 1 || normalized.length > tens + 2) return -1;
  const high = tens === 0 ? 1 : digits.indexOf(normalized.slice(0, tens));
  const low = tens === normalized.length - 1 ? 0 : digits.indexOf(normalized.slice(tens + 1));
  return high < 1 || low < 0 ? -1 : high * 10 + low;
}

const frequencyPrefix =
  /^(每天|每日|每早|每晚|(?:每个?)?工作日|每?周一[至到-]周?五|每个?(?:周|星期|礼拜)([一二三四五六日天])|every (sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b|every weekday\b|weekdays\b|every day\b|daily\b)\s*/i;
const englishDays = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
// Even unsupported recurrences should never be mistaken for an instruction to run now.
const recurringRequest =
  /^(?:每个?(?:周|星期|礼拜|月|年|小时|分钟|隔)|every\s+(?:week|month|year|hour|minute|\d+)\b|(?:weekly|monthly|weekends)\b)/i;

/** Only remove a complete, leading schedule. The remaining text is the task sent on each run. */
function firstTaskSchedule(match: RegExpExecArray, body: string): FirstTaskSchedule | null {
  const [, frequency, chineseDay, englishDay] = match;
  const weekday = chineseDay
    ? "日一二三四五六".indexOf(chineseDay === "天" ? "日" : chineseDay)
    : englishDay
      ? englishDays.indexOf(englishDay.toLowerCase())
      : undefined;
  const clock =
    /^(早上|早晨|早|上午|中午|下午|晚上|晚|凌晨|at\s+)?\s*(\d{1,2}|[零〇一二两三四五六七八九十]{1,3})\s*(?:[:：](\d{2})|[点时](?:(半|[一三13]刻)|(\d{1,2}|[零〇一二两三四五六七八九十]{1,3})分|(\d{2}|[一二三四五]?十[一二三四五六七八九]?))?|(?=[ap]m\b))(?:\s*(am|pm)\b)?/i.exec(
      body,
    );
  if (!clock) return null;
  const [prefix, dayPart, hourText, numericMinute, fraction, minuteText, shortMinute, suffix] =
    clock;
  const period = suffix?.toLowerCase() ?? dayPart ?? frequency!;
  let hour = clockNumber(hourText!);
  const minute = fraction
    ? fraction === "半"
      ? 30
      : /^[一1]/.test(fraction)
        ? 15
        : 45
    : clockNumber(numericMinute ?? minuteText ?? shortMinute ?? "0");
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  if (suffix && (hour < 1 || hour > 12)) return null;
  if (hour === 12 && /凌晨|晚|am/.test(period)) {
    hour = 0;
  } else if (hour < 12 && (/下午|晚|pm/.test(period) || (period === "中午" && hour < 11))) {
    hour += 12;
  }
  const rest = body
    .slice(prefix.length)
    .trimStart()
    .replace(/^[,，、:：]\s*/, "");
  // Don't strip the first time of a range, a list, or a partially parsed clock.
  if (/^(?:\d|[:：]\d|[ap]m\b|[一二三四五六七八九十]刻|半|之?[前后]|左右)/i.test(rest)) return null;
  if (
    /(?:^|[至到和与及或~–,，、;-]|and\b|to\b|at\b|早上|早晨|早|上午|中午|下午|晚上|晚|凌晨)\s*[\d零〇一二两三四五六七八九十]{1,3}\s*(?:[点时]|[:：]\d|[ap]m\b)/i.test(
      rest,
    )
  )
    return null;
  return {
    plan:
      weekday !== undefined
        ? "weekly"
        : /工作日|周一|weekday/i.test(frequency!)
          ? "weekdays"
          : "daily",
    ...(weekday !== undefined ? { weekday } : {}),
    time: [hour, minute].map((n) => String(n).padStart(2, "0")).join(":"),
    prompt: rest,
  };
}

/** The preview and the submit action must always refer to the same task and time. */
export function firstTaskDraft(request: string, choices: FirstTaskChoices) {
  const text = request.trim();
  const requestStart = text.replace(/^(?:请你?(?:帮我)?|帮我|please\s+)?\s*[在于]?\s*/i, "");
  const frequency = frequencyPrefix.exec(requestStart);
  const detected = frequency
    ? firstTaskSchedule(frequency, requestStart.slice(frequency[0].length))
    : null;
  const unresolvedSchedule = !detected && (!!frequency || recurringRequest.test(requestStart));
  const suggestedMode = detected || unresolvedSchedule ? "schedule" : "now";
  const mode = !text ? "profile" : (choices.mode ?? suggestedMode);
  const time = choices.time ?? detected?.time ?? "09:00";
  const plan = choices.plan ?? detected?.plan ?? "daily";
  const weekday = choices.weekday ?? detected?.weekday ?? 1;
  const prompt = detected?.prompt ?? text;
  const task: BotFirstTask | undefined =
    !prompt || mode === "profile" || (mode === "schedule" && unresolvedSchedule)
      ? undefined
      : mode === "schedule"
        ? { kind: mode, prompt, cron: cronFromPlan(plan, time, weekday) }
        : { kind: mode, prompt };
  return {
    mode,
    plan,
    weekday,
    unresolvedSchedule,
    time,
    task,
    instructions: mode === "profile" ? text : "",
  };
}
