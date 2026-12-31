import { createHash } from "node:crypto";
import { VersionedStore } from "@t3tools/pac-app-sdk";
import { isId, isAsset, requireValue, problem } from "./projects.js";
import { recipeFor } from "../public/recipes.js";
import {
  completedChats,
  defaultDaily,
  delegationIcons,
  memoryGroups,
  featureNames,
  memoryContext,
  periods,
} from "../public/personalModel.js";

const defaults = () => ({
  features: { review: true, research: true, memory: true, skills: true, feedback: true },
  daily: { ...defaultDaily },
  memories: [],
  discoveries: null,
  events: [],
});
const text = (s, max) => typeof s === "string" && s.length <= max;
const nonempty = (s, max) => text(s, max) && s.trim().length > 0;
const array = (list, max) => Array.isArray(list) && list.length <= max;
const image = (id) => id === "" || (isAsset(id) && !/\.(mp4|webm|mov)$/.test(id));
function webLink(url, max) {
  if (
    !text(url, max) ||
    !/^https?:\/\//i.test(url) ||
    Array.from(url).some((ch) => ch.charCodeAt(0) <= 32) ||
    !URL.canParse(url)
  )
    return false;
  const location = new URL(url);
  return !location.username && !location.password;
}
function items(rows, limit) {
  requireValue(array(rows, limit) && rows.every((r) => r && isId(r.id)), "记录格式错误或数量超过上限。");
  requireValue(new Set(rows.map((r) => r.id)).size === rows.length, "记录编号重复。");
  return rows;
}

function profile({ name, bio = "", avatar = "", cover = "", works = [], website = "" }) {
  requireValue(nonempty(name, 60) && text(bio, 500), "请检查昵称和简介。");
  requireValue(image(avatar) && image(cover), "头像与封面请选择图片。");
  requireValue(website === "" || webLink(website, 300), "请使用不带登录信息的 http 或 https 网址。");
  requireValue(array(works, 200) && works.every(isId), "主页最多展示 200 件作品。");
  return { name: name.trim(), bio: bio.trim(), website, avatar, cover, works: [...new Set(works)] };
}

function collection({ clips }) {
  return {
    clips: items(clips, 300).map(({ id, title, asset, url, source, board = "" }) => {
      requireValue(nonempty(title, 100) && ["clips", "pinterest"].includes(source), "请检查灵感标题和来源。");
      requireValue(text(board, 60), "分组名称不能超过 60 字。");
      requireValue(
        (asset === undefined || isAsset(asset)) &&
          (url === undefined || webLink(url, 1200)) &&
          (url || asset),
        "请提供素材或不带登录信息的网页地址。",
      );
      return {
        id,
        title: title.trim(),
        source,
        board: board.trim(),
        ...(asset && { asset }),
        ...(url && { url }),
      };
    }),
  };
}

// Count distinct projects, not chat turns. Keep private summaries free of
// project names, user messages and model output.
async function discoverSkills(projects, instanceId) {
  const recent = (await projects.list()).filter((p) => !p.archived).slice(0, 24);
  const usage = new Map();
  let checked = 0;
  for (const { id } of recent) {
    const project = await projects.read(id).catch((error) => {
      if (error.status !== 404) throw error;
    });
    if (!project || project.archived) continue;
    checked++;
    const ids = new Set(completedChats(project, instanceId).map((job) => job.recipe));
    for (const key of ids) if (recipeFor(key)) usage.set(key, (usage.get(key) ?? 0) + 1);
  }
  const matches = [...usage].filter(([, count]) => count >= 4).sort((a, b) => b[1] - a[1]);
  return { checked, matches };
}

async function assistant({ features, daily, memories, learn, forgetSkills }, prev, instanceId, projects) {
  requireValue(features && Object.keys(featureNames).every((k) => typeof features[k] === "boolean"));
  const current = Object.fromEntries(Object.keys(featureNames).map((k) => [k, features[k]]));
  const rows = items(memories, 100).map(({ id, group, text, enabled }) => {
    requireValue(
      memoryGroups.includes(group) && nonempty(text, 600) && typeof enabled === "boolean",
      "请选择分类并填写 600 字以内的记忆。",
    );
    return { id, group, text: text.trim(), enabled };
  });
  const events = [...prev.events];
  const log = (action) => events.unshift({ action, at: Date.now() });
  const limits = { ...defaultDaily, ...prev.daily };
  if (daily !== undefined) {
    for (const key of Object.keys(defaultDaily)) {
      const limit = daily?.[key];
      requireValue(Number.isInteger(limit) && limit >= 0 && limit <= 8, "每日次数需为 0 到 8 之间的整数。");
      if (limits[key] !== limit) log(`${featureNames[key]} · 每日触发 ${limit} 次`);
      limits[key] = limit;
    }
  }
  for (const [key, label] of Object.entries(featureNames)) {
    if (current[key] !== prev.features[key]) log((current[key] ? "开启" : "关闭") + label);
  }
  for (const row of rows) {
    const old = prev.memories.find((item) => item.id === row.id);
    if (!old) log("添加记忆 · " + row.group);
    else if (old.text !== row.text || old.group !== row.group) log("修改记忆 · " + row.group);
    else if (old.enabled !== row.enabled) log((row.enabled ? "启用" : "停用") + "记忆 · " + row.group);
  }
  for (const old of prev.memories)
    if (!rows.some((item) => item.id === old.id)) log("删除记忆 · " + old.group);
  let discoveries = prev.discoveries ?? null;
  if (learn === true) {
    requireValue(current.skills && instanceId && projects, "请先连接 Agent 并开启自进化技能。");
    discoveries = await discoverSkills(projects, instanceId);
    log(`学习 ${discoveries.checked} 个项目，发现 ${discoveries.matches.length} 个常用技能`);
  } else if (forgetSkills === true && discoveries) {
    discoveries = null;
    log("清除技能学习记录");
  }
  return {
    instanceId,
    features: current,
    daily: limits,
    memories: rows,
    discoveries,
    events: events.slice(0, 100),
  };
}

function schedules({ tasks }) {
  return {
    tasks: items(tasks, 100).map(
      ({ id, title, prompt, agent, refs, project, icon, start, period, paused, budget, history }) => {
        requireValue(nonempty(title, 80) && nonempty(prompt, 3500), "请填写名称和任务指令。");
        requireValue(text(agent, 256) && (project === "" || isId(project)) && delegationIcons.includes(icon));
        requireValue(array(refs, 10) && refs.every(isAsset), "一次最多添加 10 项参考素材。");
        requireValue(
          text(start, 16) &&
            /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(start) &&
            Number.isFinite(Date.parse(start + "Z")) &&
            new Date(start + "Z").toISOString().slice(0, 16) === start &&
            typeof period === "string" &&
            Object.hasOwn(periods, period),
          "请检查计划时间。",
        );
        requireValue(
          typeof paused === "boolean" && Number.isInteger(budget) && budget >= 0 && budget <= 999999,
          "请检查单次预算。",
        );
        requireValue(
          array(history, 40) &&
            history.every(
              (r) =>
                r &&
                Number.isSafeInteger(r.at) &&
                r.at >= 0 &&
                r.at < 8640000000000000 &&
                isId(r.project) &&
                isId(r.thread) &&
                typeof r.trial === "boolean",
            ),
        );
        return {
          id,
          title: title.trim(),
          prompt: prompt.trim(),
          agent,
          refs,
          project,
          icon,
          start,
          period,
          paused,
          budget,
          history: history.map(({ at, project, thread, trial }) => ({ at, project, thread, trial })),
        };
      },
    ),
  };
}

// Usage has its own version so an open project never invalidates an unsaved
// preference form. The store serializes requests for the same owner and agent.
async function claimTips(store, key, { requestTips, offset }, now) {
  requireValue(
    array(requestTips, 2) &&
      requestTips.length > 0 &&
      requestTips.every((name) => typeof name === "string" && Object.hasOwn(defaultDaily, name)),
  );
  requireValue(Number.isInteger(offset) && offset >= -840 && offset <= 720);
  const day = new Date(now - offset * 60000).toISOString().slice(0, 10);
  const granted = [];
  await store.write(key + "-usage", null, async (prev) => {
    const settings = (await store.read(key)) ?? defaults();
    const history = prev?.days ?? [];
    const counts = history.find((row) => row.day === day) ?? { day, review: 0, research: 0 };
    for (const name of new Set(requestTips)) {
      const limit = settings.daily?.[name] ?? defaultDaily[name];
      if (settings.features[name] && counts[name] < limit) {
        counts[name]++;
        granted.push(name);
      }
    }
    // Retain nearby dates if a user travels across a time-zone boundary.
    return { days: [counts, ...history.filter((row) => row.day !== day)].slice(0, 3) };
  });
  return { granted };
}

export async function personalAt(dir, projects, now = Date.now) {
  const store = await new VersionedStore(dir).init();
  return async function access(visitor, part, instanceId = "", data) {
    if (visitor?.kind !== "user" || !visitor.id)
      throw problem(403, "请从 PAC 桌面打开 PAC Art。", "forbidden");
    requireValue(["profile", "schedules", "arti", "context", "features", "clips", "dates"].includes(part));
    const scope = part === "dates" ? "schedules" : part;
    const scoped = part === "context" || part === "arti" || part === "features";
    requireValue(text(instanceId, 256) && (scoped || instanceId === ""));
    const key = createHash("sha256")
      .update(JSON.stringify([visitor.id, scoped ? "arti" : scope, instanceId]))
      .digest("hex");
    if (data === undefined) {
      const doc = await store.read(key);
      // Sidebar summaries need only floating dates, never delegation titles,
      // prompts, media, project destinations or conversation identifiers.
      if (part === "dates")
        return {
          dates: (doc?.tasks ?? [])
            .filter((t) => !t.paused)
            .map((t) => ({
              start: t.start,
              period: t.period,
              lastRun: t.history.find((entry) => !entry.trial)?.at,
            })),
        };
      if (part === "context") return { preferences: memoryContext(doc, instanceId) };
      if (part === "features")
        return {
          instanceId,
          features: (doc ?? defaults()).features,
          daily: { ...defaultDaily, ...doc?.daily },
        };
      if (part === "arti" && doc) return { ...doc, daily: { ...defaultDaily, ...doc.daily } };
      if (doc) return doc;
      if (part === "profile") {
        const name = visitor.label && visitor.label !== visitor.id && visitor.label.trim().slice(0, 60);
        return { version: 0, ...profile({ name: name || "PAC Art" }) };
      }
      if (part === "schedules") return { version: 0, tasks: [] };
      if (part === "clips") return { version: 0, clips: [] };
      return { version: 0, ...defaults(), instanceId };
    }
    if (part === "arti" && data?.requestTips !== undefined) {
      requireValue(data.instanceId === instanceId);
      return claimTips(store, key, data, now());
    }
    requireValue(
      part !== "context" &&
        part !== "features" &&
        part !== "dates" &&
        Number.isSafeInteger(data?.version) &&
        data.version >= 0,
    );
    return store.write(key, data.version, (previous) => {
      if (part === "profile") return profile(data);
      if (part === "schedules") return schedules(data);
      if (part === "clips") return collection(data);
      requireValue(data.instanceId === instanceId);
      return assistant(data, previous ?? defaults(), instanceId, projects);
    });
  };
}
