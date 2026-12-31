// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- Plain PAC runtime module.
import * as NodeCrypto from "node:crypto";
import { isRecord, nowIso, PacHttpError } from "../util.ts";

export interface FactoryRun {
  id: string;
  kind: "cli" | "bot";
  phase: "queued" | "starting" | "running" | "waiting" | "failed" | "done";
  queuedAt: number;
  startedAt?: number;
  session?: string;
  error?: string;
}

export interface Task {
  id: number;
  revision: number;
  projectId: string | null;
  group: string;
  owner: string;
  priority: "高" | "中" | "低";
  title: string;
  description: string;
  feedback: string;
  session: string;
  files: { name: string; url: string }[];
  state: number;
  time: string;
  returned: boolean;
  run?: FactoryRun;
}

function invalid(message = "任务参数无效"): never {
  throw new PacHttpError(400, "invalid_argument", message);
}
export function conflict(): never {
  throw new PacHttpError(409, "conflict", "任务已更新，请刷新后重试");
}
function field(value: unknown, limit: number, required = false) {
  if (typeof value !== "string" || value.length > limit || (required && !value.trim())) invalid();
  return value;
}
export function parseMutation(data: unknown) {
  if (!isRecord(data) || !isRecord(data.task)) invalid();
  const { task, action } = data;
  const requestId = field(data.requestId, 64, true);
  if (!/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(requestId)) invalid();
  if (
    action !== "save" &&
    action !== "approve" &&
    action !== "return" &&
    action !== "retry" &&
    action !== "import" &&
    action !== "delete"
  )
    invalid();
  const { id, revision, state, priority } = task;
  if (
    typeof id !== "number" ||
    !Number.isSafeInteger(id) ||
    id < 0 ||
    (id > 0 && (!Number.isSafeInteger(revision) || action === "import")) ||
    (!id && action !== "import" && action !== "save") ||
    typeof state !== "number" ||
    ![0, 1, 2, 3].includes(state) ||
    (priority !== "高" && priority !== "中" && priority !== "低")
  )
    invalid();
  if (!Array.isArray(task.files) || task.files.length > 32) invalid();
  let bytes = 0;
  const files = task.files.map((f: unknown) => {
    if (!isRecord(f)) invalid();
    const name = field(f.name, 255, true);
    const url = field(f.url, 2_001_024, true);
    if (
      /[/\\\u0000-\u001f]/.test(name) ||
      name === "." ||
      name === ".." ||
      !/^data:[\w.+/-]*;base64,[a-z0-9+/]*={0,2}$/i.test(url)
    )
      invalid("任务附件无效");
    bytes += Buffer.byteLength(url.slice(url.indexOf(",") + 1), "base64");
    if (bytes > 1_500_000) invalid("附件总大小不能超过 1.5 MB");
    return { name, url };
  });
  const owner = field(task.owner, 256, true);
  if (owner === "bot:" || owner.trim() !== owner) invalid();
  const model = field(data.model ?? "", 512);
  const draft = {
    id,
    revision: id ? Number(revision) : 0,
    state,
    owner,
    priority,
    files,
    projectId: task.projectId == null ? null : field(task.projectId, 256, true),
    title: field(task.title, 512, true).trim(),
    description: field(task.description, 64_000),
    feedback: field(task.feedback, 16_000),
    session: field(task.session, 512),
  } satisfies Partial<Task>;
  return { requestId, action, draft, model };
}
export type Mutation = ReturnType<typeof parseMutation>;

export function schedulesAgent({ action, draft }: Mutation, previous?: Task) {
  return (
    action !== "import" &&
    action !== "approve" &&
    draft.owner !== "我" &&
    (action !== "save" || draft.owner !== previous?.owner || previous.run?.phase === "queued")
  );
}

export function updateTask(input: Mutation, previous: Task | undefined, group: string): Task {
  const { action, draft } = input;
  if (draft.id && (!previous || previous.revision !== draft.revision)) conflict();
  const prior = previous?.run;
  if (prior && ["starting", "running", "waiting"].includes(prior.phase)) conflict();
  const agent = draft.owner !== "我";
  const changed = previous?.owner !== draft.owner || previous?.projectId !== draft.projectId;
  const task: Task = {
    ...draft,
    group,
    revision: draft.revision + 1,
    time: nowIso(),
    returned: previous?.returned === true && !changed && draft.state < 2,
  };
  // Legacy imports are inert. Never trust a client-provided execution id, status or reply.
  if (action === "import") return task;
  if (previous?.state === 3 && changed) conflict();
  if (prior && prior.phase !== "queued" && draft.owner === previous?.owner && changed)
    invalid("执行记录已绑定原项目");
  if (action === "approve" || action === "return") {
    if (previous?.state !== 2) conflict();
    if (action === "approve") {
      if (changed) invalid("确认时不能更换负责人或项目");
      return { ...previous, revision: task.revision, time: task.time, state: 3, returned: false };
    }
    if (!task.feedback.trim()) invalid("请填写修改要求");
    task.state = 1;
    task.returned = true;
  } else if (action === "retry") {
    if (prior?.phase !== "failed" || !agent || changed) conflict();
  } else if (previous?.state === 2 && (draft.state !== 2 || changed)) {
    conflict();
  }
  if (!agent) return task;
  if (!schedulesAgent(input, previous)) {
    if (prior && previous?.state !== task.state) conflict();
    if (prior) task.run = prior;
    return task;
  }
  const kind = draft.owner.startsWith("bot:") ? "bot" : "cli";
  if (kind === "bot" && task.files.length) invalid("Bot 暂不支持附件");
  const queued = !changed && prior?.phase === "queued";
  // Reordering or editing a waiting card keeps the model it was queued with.
  if (kind === "cli" && !queued && !input.model.trim()) invalid("请选择可用模型");
  task.state = 0;
  task.run = queued
    ? prior
    : { id: NodeCrypto.randomUUID(), phase: "queued", kind, queuedAt: Date.now() };
  return task;
}
