import { designMemory } from "./rounds.js";
import { api, post, uid, storage } from "./common.js";
import { initPages, switchPage } from "./pageData.js";

export const projects = async () => (await api("api/projects")).projects;
export const projectURL = (id) => "api/projects/" + encodeURIComponent(id);
export const createProject = (data) => post("api/projects", data);
export const updateProject = (data) => api(projectURL(data.id), { method: "PUT", data });

export function session(doc, change) {
  initPages(doc);
  let timer,
    saving,
    dirty = false,
    clash,
    lastError,
    disposed = false,
    remote = 0;
  const key = "pending-" + doc.id;
  const recover = () => {
    const receipts = storage.get(key, {});
    for (const m of doc.messages) {
      if (m.job?.state !== "submitting") continue;
      const id = receipts[m.id];
      // Another window may still be waiting for the generation POST. Never
      // overwrite its in-flight submission with an assumed failure.
      if (!id) continue;
      m.job = { ...m.job, state: "pending", id };
      dirty = true;
    }
  };
  function info() {
    if (!disposed)
      change(clash ? "conflict" : lastError ? "error" : saving || dirty ? "saving" : "saved", lastError);
  }
  function mark() {
    dirty = true;
    clearTimeout(timer);
    timer = setTimeout(() => flush().catch(() => {}), 300);
    info();
  }
  function receipt(message, id) {
    storage.set(key, { ...storage.get(key, {}), [message.id]: id });
    Object.assign(message.job, { id, state: "pending" });
    mark();
  }
  async function flush() {
    clearTimeout(timer);
    if (clash) throw Error("项目已有更新，请先处理保存冲突。");
    if (saving) return saving;
    if (!dirty) return;
    lastError = null;
    saving = (async () => {
      while (dirty) {
        dirty = false;
        const data = structuredClone(doc);
        try {
          const saved = await updateProject(data);
          doc.version = saved.version;
          doc.updatedAt = saved.updatedAt;
          const pending = storage.get(key, {});
          for (const m of data.messages) if (m.job?.id) delete pending[m.id];
          storage.set(key, pending);
        } catch (error) {
          dirty = true;
          if (error.status === 409 || error.status === 404) clash = true;
          lastError = error.message;
          throw error;
        }
      }
    })().finally(() => {
      saving = null;
      info();
    });
    info();
    return saving;
  }
  async function sync(version, busy) {
    remote = Math.max(remote, version);
    if (saving) await saving.catch(() => {});
    if (disposed || doc.version >= remote || clash) return;
    if (dirty || busy()) {
      clash = true;
      return info();
    }
    const latest = await api(projectURL(doc.id));
    if (disposed || latest.version <= doc.version) return;
    if (dirty || saving || busy()) {
      clash = true;
      return info();
    }
    // A revision from another window must not unexpectedly move the user to its page.
    switchPage(initPages(latest), doc.pageId);
    if (!latest.projectBrand) delete doc.projectBrand;
    Object.assign(doc, latest);
    change("reload");
  }
  recover();
  if (dirty) mark();
  return {
    doc,
    mark,
    receipt,
    flush,
    sync,
    dirty: () => !!(saving || dirty || clash),
    conflict: () => !!clash,
    lost() {
      clash = true;
      info();
    },
    async copy() {
      const content = structuredClone(doc);
      content.title = content.title.slice(0, 112) + " · 副本";
      content.starred = false;
      content.archived = false;
      return createProject(content);
    },
    close() {
      disposed = true;
      clearTimeout(timer);
    },
  };
}

export function makeMessage(role, text, extra = {}) {
  return { id: uid(), role, text, ...extra };
}

export function briefContext(doc, selected, refs, chatId, samples = [], designSkill, projectBrand) {
  const thread = doc.messages.filter((m) => (m.conversation ?? "default") === chatId);
  const history = thread.slice(-10).map((m) => ({
    role: m.role,
    text: m.text.length > 760 ? m.text.slice(0, 290) + "…" + m.text.slice(-460) : m.text,
    skill: m.skill,
    stage: m.job?.stage,
    ...(m.job?.guide && { choice: m.job.guide.slice(0, 360) }),
    result: m.job?.state,
  }));
  const layer = ({
    kind,
    name,
    text,
    prompt,
    w,
    h,
    x,
    y,
    color,
    fontSize,
    bold,
    italic,
    align,
    opacity,
    angle,
    locked,
  }) => ({
    fontSize,
    bold,
    italic,
    align,
    opacity,
    angle,
    locked,
    kind,
    name,
    text: text?.slice(0, 120),
    prompt: prompt?.slice(0, 300),
    w: Math.round(w),
    h: Math.round(h),
    x: Math.round(x),
    y: Math.round(y),
    color,
  });
  const context = {
    title: doc.title,
    designSkill,
    ...(projectBrand && { projectBrand: projectBrand.guide }),
    decisions: designMemory(thread, designSkill?.stage),
    references: refs.map((id, i) => ({
      name: (
        doc.nodes.find((n) => n.asset === id)?.name ||
        designSkill?.referenceRoles?.[i] ||
        (samples[i]?.kind === "video" ? "参考视频" : "参考图")
      ).slice(0, 70),
      description: doc.nodes.find((n) => n.asset === id)?.prompt?.slice(0, 160),
      ...samples[i],
    })),
    selection: selected.slice(0, 6).map((n, i) => ({ layer: i + 1, ...layer(n) })),
    history,
    layers: doc.nodes
      .filter((n) => !n.hidden)
      .slice(-12)
      .map(layer),
  };
  // Preserve references, the selection and the most recent turns when a
  // document has long text layers. Never truncate a JSON string mid-value.
  let encoded = JSON.stringify(context);
  while (encoded.length > 12000 && (context.layers.length || history.length)) {
    if (context.layers.length) context.layers.shift();
    else history.shift();
    encoded = JSON.stringify(context);
  }
  while (encoded.length > 12000 && context.selection.length) {
    context.selection.pop();
    encoded = JSON.stringify(context);
  }
  if (encoded.length > 12000) throw Error("参考图信息太长，请减少参考图数量。");
  return encoded;
}
