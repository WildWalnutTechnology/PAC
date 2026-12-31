import { ui, uiLocale } from "./i18n.js";
import {
  toBase64 as base64,
  fromBase64 as bytesFrom,
  writeId,
} from "./binary.js";
import { isSlidesPhone } from "./phone-layout.js";
import { recoveryStore } from "./drafts.js";
const byId = (id) => document.getElementById(id);
const deckType = /\.(pptx|potx|ppsx|ppt|pot|pps|deckcraft)$/i;
const supportsLight = /\.(pptx|potx|ppsx)$/i;

// Some browsers expose a software WebGL context even without acceleration.
// Keep the renderer string local and transient. Unknown hardware keeps the full canvas.
let softwarePages = false;

export function softwareWebGL(gl) {
  try {
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    return Boolean(
      info &&
        /swiftshader|llvmpipe|softpipe|microsoft basic render driver|software rasterizer/i.test(
          gl.getParameter(info.UNMASKED_RENDERER_WEBGL),
        ),
    );
  } catch {
    return false;
  }
}

// On a narrow touch display the desktop ribbon and thumbnail strip leave only
// a sliver of canvas. Pick once per open so rotation never resets an edit.
export function preferLightEditor(name, compact = softwarePages || isSlidesPhone() || matchMedia(
  "(pointer: coarse) and (max-width: 719px), (pointer: coarse) and (max-height: 450px)",
).matches) {
  return supportsLight.test(name) && compact;
}

const urlFor = (name) => "api/file/" + encodeURIComponent(name);

export async function request(path, options) {
  let response;
  try {
    response = await fetch(new URL(path, document.baseURI), options);
  } catch (issue) {
    if (issue.name === "AbortError") throw issue;
    throw Object.assign(new Error(ui("暂时连不上云电脑，请稍后重试。")), {
      status: 0,
    });
  }
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw Object.assign(
      new Error(
        data.message ? ui(data.message) :
          (response.status === 401
            ? ui("应用连接已过期，请从 PAC 桌面重新打开。")
            : ui("请求失败（{0}）", response.status)),
      ),
      {
        status: response.status,
      },
    );
  }
  return response;
}

export async function json(path, method, body) {
  return (
    await request(path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  ).json();
}

export function downloadBlob(name, bytes) {
  const href = URL.createObjectURL(
    bytes instanceof Blob ? bytes : new Blob([bytes]),
  );
  const link = document.createElement("a");
  link.href = href;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(href), 30000);
}

export function editor({
  notice,
  error,
  modal,
  closeModal,
  backToLibrary,
  author,
}) {
  const surface = byId("surface"),
    loading = byId("loading"),
    state = byId("state");
  let session;
  const drafts = recoveryStore(request);
  const prompted = new Set();
  const scheme = matchMedia("(prefers-color-scheme: dark)");
  const alive = (s) => session === s;
  const setState = (s, value) => {
    if (alive(s)) state.textContent = value;
  };
  function setName(s, name) {
    s.name = name;
    byId("doc-name").textContent = name;
    document.title = name + " · PAC PPT";
    const url = new URL(location.href);
    url.searchParams.set("deck", name);
    history.replaceState(null, "", url);
  }
  function reset() {
    if (!session) return;
    clearTimeout(session.timeout);
    clearTimeout(session.autosave);
    clearTimeout(session.retry);
    session.controller.abort();
    session.frame?.remove();
    byId("canvas-nav").hidden = true;
    session = null;
    byId("editor").hidden = true;
    byId("library").hidden = false;
  }
  function leave() {
    reset();
    const url = new URL(location.href);
    for (const key of ["deck", "target", "pac_target"])
      url.searchParams.delete(key);
    history.replaceState(null, "", url);
    document.title = "PAC PPT";
    backToLibrary();
  }
  function downloadRecovery(s) {
    if (s.recovery) downloadBlob(s.recovery.name, s.recovery.bytes);
  }
  async function offerDraft(s) {
    const draft = await s.journal.latest().catch(() => null);
    if (!draft || !alive(s) || prompted.has(draft.id) || byId("dialog").open)
      return;
    prompted.add(draft.id);
    const { meta, bytes } = draft;
    const text = meta.mode === "text";
    modal(
      ui("发现尚未保存的修改"),
      ui("上次编辑的恢复副本保存在这台设备。可以另存为一份文稿，继续编辑。"),
      [
        [ui("稍后"), () => {}],
        [
          ui("下载恢复文件"),
          () =>
            downloadBlob(
              text ? s.name + ".txt" : meta.name,
              text
                ? new Blob(
                    [
                      meta.changes
                        .map((c) => ui("第 {0} 页　{1}", c.slide, c.text))
                        .join("\n"),
                    ],
                    { type: "text/plain;charset=utf-8" },
                  )
                : bytes,
            ),
        ],
        [
          ui("另存并打开"),
          async () => {
            const out = text
              ? await request(urlFor(s.name) + "?textCopy", {
                  method: "POST",
                  headers: {
                    "Content-Type": "application/json",
                    "If-Match": '"' + meta.revision + '"',
                    "Idempotency-Key": draft.id,
                  },
                  body: JSON.stringify({ changes: meta.changes }),
                })
              : await request(
                  "api/import?edited=1&name=" + encodeURIComponent(meta.name),
                  {
                    method: "POST",
                    headers: { "Idempotency-Key": draft.id },
                    body: bytes,
                  },
                );
            const record = await out.json();
            await s.journal.remove(draft.id);
            if (alive(s)) open(record.name, s.mode === "light");
          },
          true,
        ],
      ],
    );
  }
  function recover(s, name, bytes, issue, write) {
    if (!alive(s)) return;
    s.recovery = { name, bytes, write };
    clearTimeout(s.retry);
    if (
      write &&
      (issue.status === 0 || issue.status === 429 || issue.status >= 500)
    ) {
      setState(s, ui("尚未保存，将自动重试"));
      const delay = Math.min(60000, 2000 * 2 ** Math.min(s.attempts++, 5));
      s.retry = setTimeout(() => {
        if (alive(s)) void save(s).catch(() => {});
      }, delay);
      return;
    }
    setState(s, ui("保存待处理"));
    modal(ui("保存当前编辑"), issue.message, [
      [ui("下载副本"), () => downloadRecovery(s)],
      [
        ui("在文稿库另存一份"),
        async () => {
          const latest = s.dirty ? await snapshot(s) : { name, bytes };
          const record = await (
            await request(
              "api/import?edited=1&name=" + encodeURIComponent(latest.name),
              {
                method: "POST",
                headers: { "Idempotency-Key": writeId() },
                body: latest.bytes,
              },
            )
          ).json();
          s.recovery = null;
          s.bindings.set(name, record);
          setName(s, record.name);
          void s.journal.clear();
          setState(s, ui("已保存副本"));
          notice(ui("已另存为 {0}", record.name));
        },
        true,
      ],
    ]);
  }
  async function persist(s, name, bytes, saveAs, operation = writeId()) {
    const original = s.bindings.get(name);
    const target = saveAs ? null : original;
    void s.journal.write({ mode: "full", name }, bytes);
    try {
      const response = target
        ? await request(urlFor(target.name), {
            method: "PUT",
            headers: {
              "If-Match": '"' + target.revision + '"',
              "Idempotency-Key": operation,
            },
            body: bytes,
          })
        : await request(
            "api/import?edited=1&name=" + encodeURIComponent(name),
            {
              method: "POST",
              headers: { "Idempotency-Key": operation },
              body: bytes,
            },
          );
      const record = await response.json();
      s.bindings.set(name, record);
      if (alive(s)) {
        s.recovery = null;
        s.attempts = 0;
        clearTimeout(s.retry);
        void s.journal.clear();
        setName(s, record.name);
        setState(s, s.dirty ? ui("有未保存的编辑") : ui("已保存"));
      }
    } catch (issue) {
      recover(s, name, bytes, issue, {
        saveAs,
        operation,
        retryable:
          issue.status === 0 || issue.status === 429 || issue.status >= 500,
      });
      throw issue;
    }
  }
  function enqueue(s, name, bytes, saveAs) {
    if (!deckType.test(name)) {
      downloadBlob(name, bytes);
      return Promise.resolve();
    }
    s.writes++;
    const result = s.queue.then(async () => {
      const active = await api(s).execute("file.info");
      const path = active.path?.split(/[\\/]/).pop();
      if (!saveAs && name !== path) {
        downloadBlob(name, bytes);
        return;
      }
      const documents = (await api(s).uiInspect()).documents;
      const duplicate =
        documents.filter((d) => d.path?.split(/[\\/]/).pop() === name).length >
        1;
      if (duplicate) {
        const issue = new Error(
          ui("编辑器内有两份同名文稿。请为当前编辑另存一份。"),
        );
        recover(s, name, bytes, issue);
        throw issue;
      }
      setState(s, ui("正在保存…"));
      await persist(s, name, bytes, saveAs || !s.bindings.has(name));
    });
    s.queue = result
      .catch(() => {})
      .finally(() => {
        s.writes--;
      });
    return result;
  }
  function api(s) {
    const client = s?.frame?.contentWindow?.deckcraft;
    if (!client) throw new Error(ui("编辑器正在启动。"));
    return client;
  }
  async function snapshot(s) {
    const info = await api(s).execute("file.info");
    const source = (info.path || s.name).split(/[\\/]/).pop();
    const name = /\.(pptx|potx|ppsx|deckcraft)$/i.test(source)
      ? source
      : source.replace(/\.[^.]+$/, "") + ".pptx";
    const format = name.split(".").pop().toLowerCase();
    const { data } = await api(s).execute("file.saveBytes", { format });
    return { name, bytes: bytesFrom(data) };
  }
  async function saveForExit(s) {
    if (s.light) return s.light.save();
    const docs = (await api(s).uiInspect()).documents;
    if (docs.length <= 1) return save(s);
    for (const [index, doc] of docs.entries()) {
      if (!doc.dirty) continue;
      await api(s).execute("window.next", { index });
      const current = await snapshot(s);
      // A same-named document in another editor tab needs its own cloud record.
      const unique = docs.filter((d) => d.path === doc.path).length === 1;
      await persist(
        s,
        current.name,
        current.bytes,
        !unique || !s.bindings.has(current.name),
      );
    }
  }
  async function save(s = session) {
    if (!s?.ready) return;
    if (s.light) return s.light.save();
    if (s.activeSave) return s.activeSave;
    if (s.recovery) {
      const { name, bytes, write } = s.recovery;
      if (!write?.retryable) {
        const current = s.dirty ? await snapshot(s) : s.recovery;
        recover(
          s,
          current.name,
          current.bytes,
          new Error(ui("上一次保存有冲突，请保留副本。")),
        );
        return;
      }
      clearTimeout(s.retry);
      s.activeSave = persist(s, name, bytes, write.saveAs, write.operation);
      try {
        await s.activeSave;
      } finally {
        s.activeSave = null;
      }
      if (!s.dirty) return;
    }
    s.activeSave = (async () => {
      await s.queue;
      if (!s.dirty) return;
      // The engine posts the bytes before acknowledging file.save. Wait for the server as well.
      let timer;
      const delivery = new Promise((resolve, reject) => {
        s.saveAck = { resolve, reject };
        timer = setTimeout(() => reject(new Error(ui("编辑器保存超时。"))), 60000);
      });
      try {
        await Promise.all([delivery, api(s).execute("file.save")]);
      } finally {
        clearTimeout(timer);
        s.saveAck = null;
      }
    })();
    try {
      await s.activeSave;
    } finally {
      s.activeSave = null;
    }
  }
  function schedule(s) {
    clearTimeout(s.autosave);
    if (!s.dirty || s.recovery || !s.ready) return;
    s.autosave = setTimeout(() => {
      if (alive(s))
        void save(s).catch((issue) => {
          if (!s.recovery) error(issue);
        });
    }, 1400);
  }
  function progress(s, label) {
    if (alive(s)) byId("load-label").textContent = label;
  }
  function waitForEngine(s) {
    clearTimeout(s.timeout);
    s.timeout = setTimeout(
      () => failed(s, new Error(ui("完整画布连接超时。"))),
      60000,
    );
  }
  function unlocked(s, status) {
    if (!alive(s)) return;
    clearTimeout(s.timeout);
    s.ready = true;
    loading.hidden = true;
    setState(s, status);
    byId("save").disabled = false;
    byId("download").disabled = false;
    byId("quick").disabled = Boolean(s.light);
    byId("quick").hidden = Boolean(s.light);
    void offerDraft(s);
  }
  // The thumbnails, ribbon and notes are drawn in the same canvas as the slide.
  // Size the frame from the editor's own geometry and leave its preferences intact.
  function focusCanvas(focus) {
    byId("canvas-tools").setAttribute("aria-pressed", String(!focus));
    byId("canvas-focus").setAttribute("aria-pressed", String(focus));
  }
  function measureCanvas(s, layout) {
    if (!alive(s) || !layout?.canvasRect || layout.ui?.view !== "normal") return false;
    const [left, top, width, height] = layout.canvasRect;
    const [w, h] = layout.window;
    if (width <= 0 || height <= 0 || w < width || h < height) return false;
    const style = s.frame.style;
    style.setProperty("--canvas-x", left + "px");
    style.setProperty("--canvas-y", top + "px");
    style.setProperty("--canvas-sides", w - width + "px");
    style.setProperty("--canvas-bars", h - height + "px");
    return true;
  }
  byId("canvas-tools").onclick = () => focusCanvas(false);
  byId("canvas-focus").onclick = async () => {
    const s = session;
    if (!s?.ready || !s.frame) return;
    const layout = await api(s).uiInspect().catch(() => null);
    if (measureCanvas(s, layout)) focusCanvas(true);
    else if (alive(s)) notice(ui("请先回到普通视图。"));
  };
  for (const [id, action] of [
    ["canvas-prev", "slide.previous"],
    ["canvas-next", "slide.next"],
  ]) {
    byId(id).onclick = () => {
      if (!session?.ready || !session.frame) return;
      void api(session).execute(action).catch(error);
    };
  }
  async function ready(s) {
    if (s.opening || s.mode !== "full") return;
    s.opening = true;
    progress(s, ui("正在读取幻灯片…"));
    const { response, bytes } = await s.source;
    if (!alive(s)) return;
    s.bindings.set(s.name, {
      name: s.name,
      revision: (response.headers.get("ETag") || "").replaceAll('"', ""),
    });
    await api(s).execute("view.dark", { on: scheme.matches });
    // Keep both the document and the Chinese font downloading while the graphics engine starts.
    // A slow or unavailable font must never prevent the document from opening.
    const register = s.font
      .then(async (font) => {
        if (!font || !alive(s)) return false;
        await api(s).execute("font.add", { data: await base64(font) });
        return true;
      })
      .catch(() => false);
    await Promise.race([
      register,
      new Promise((resolve) => setTimeout(resolve, 250)),
    ]);
    if (!alive(s)) return;
    s.frame.contentWindow.postMessage(
      { type: "deckcraft:open", name: s.name, bytes },
      location.origin,
      [bytes],
    );
    const start = Date.now(),
      title = s.name.replace(/\.[^.]+$/, "");
    while (alive(s)) {
      const doc = await api(s).execute("file.info");
      if (
        doc.path === s.name ||
        (doc.path == null &&
          (doc.title === title || doc.title === title + " (Repaired)"))
      )
        break;
      if (Date.now() - start > 30000)
        throw new Error(ui("完整画布未能打开这份文稿。"));
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!alive(s)) return;
    if (s.initialSlide > 0) {
      await api(s).execute("slide.go", { index: s.initialSlide }).catch(() => {
        if (alive(s)) notice(ui("无法定位到原来的幻灯片。"));
      });
    }
    if (!alive(s)) return;
    if (matchMedia("(pointer: coarse)").matches) {
      const layout = await api(s).uiInspect().catch(() => null);
      if (!alive(s)) return;
      if (measureCanvas(s, layout)) {
        focusCanvas(true);
        byId("canvas-nav").hidden = false;
      }
    }
    unlocked(s, ui("已打开"));
    s.frame.focus();
    void register.then((ok) => {
      if (!ok && alive(s)) notice(ui("中文字体暂未加载，文稿可以继续编辑。"));
    });
  }
  function failed(s, issue) {
    if (!alive(s) || s.ready) return;
    clearTimeout(s.timeout);
    if (
      s.mode === "full" &&
      s.canLight &&
      ![401, 403, 404].includes(issue.status)
    ) {
      open(s.name, true, s.initialSlide);
      return;
    }
    progress(s, issue.message || ui("暂时无法打开文稿。"));
    byId("load-retry").hidden = false;
    byId("load-exit").hidden = false;
    loading.hidden = false;
    setState(s, ui("打开失败"));
  }
  async function startLight(s) {
    const [{ lightEditor }, { previewWindow }, read] = await Promise.all([
      import("./light-editor.js"),
      import("./preview-window.js"),
      request(urlFor(s.name) + "?text", { signal: s.controller.signal }).then((r) => r.json()),
    ]);
    if (!alive(s)) return;
    s.light = await lightEditor({
      read,
      previewWindow,
      surface,
      initialSlide: s.initialSlide,
      name: s.name,
      request,
      signal: s.controller.signal,
      notice,
      journal: s.journal,
      state: (value) => setState(s, value),
      onDirty: (flag) => {
        if (alive(s)) s.dirty = flag;
      },
      advanced: async (slide) => {
        if (s.dirty) await s.light.save();
        if (!s.dirty && alive(s)) open(s.name, false, slide);
      },
      recoverCopy: ({ revision, changes }) => {
        const operation = writeId();
        modal(ui("文稿已在别处更新"), ui("可以在原版本上保留本次修改。"), [
          [ui("继续编辑"), () => {}],
          [
            ui("下载修改文字"),
            () =>
              downloadBlob(
                s.name + ".txt",
                new Blob(
                  [
                    changes
                      .map((c) => ui("第 {0} 页　{1}", c.slide, c.text))
                      .join("\n"),
                  ],
                  { type: "text/plain;charset=utf-8" },
                ),
              ),
          ],
          [
            ui("另存为副本"),
            async () => {
              const r = await (
                await request(urlFor(s.name) + "?textCopy", {
                  method: "POST",
                  headers: {
                    "Content-Type": "application/json",
                    "If-Match": '"' + revision + '"',
                    "Idempotency-Key": operation,
                  },
                  body: JSON.stringify({ changes }),
                })
              ).json();
              open(r.name, true);
            },
            true,
          ],
        ]);
      },
    });
    if (alive(s)) unlocked(s, ui("轻量编辑"));
  }
  window.addEventListener("message", (event) => {
    const s = session;
    if (
      !s ||
      event.origin !== location.origin ||
      event.source !== s.frame?.contentWindow
    )
      return;
    const message = event.data || {};
    switch (message.type) {
      case "deckcraft:transfer":
        if (
          !s.ready &&
          !s.opening &&
          message.total > 0 &&
          message.done <= message.total
        ) {
          waitForEngine(s);
          progress(
            s,
            message.done === message.total
              ? ui("正在启动完整画布…")
              : ui("正在下载完整画布 {0}%", Math.round((message.done * 100) / message.total)),
          );
        }
        break;
      case "deckcraft:ready":
        void ready(s).catch((issue) => failed(s, issue));
        break;
      case "deckcraft:failed":
        failed(s, new Error(ui("完整画布未能加载。")));
        break;
      case "deckcraft:dirty":
        s.dirty = Boolean(message.dirty);
        if (!s.recovery && !s.writes && s.ready)
          setState(s, s.dirty ? ui("有未保存的编辑") : ui("已保存"));
        schedule(s);
        break;
      case "deckcraft:save":
        if (
          typeof message.name === "string" &&
          (message.bytes instanceof ArrayBuffer ||
            ArrayBuffer.isView(message.bytes))
        ) {
          const pending = deckType.test(message.name) ? s.saveAck : null;
          const write = enqueue(
            s,
            message.name,
            message.bytes,
            message.saveAs === true,
          );
          if (pending) void write.then(pending.resolve, pending.reject);
          else void write.catch(() => {});
        }
        break;
    }
  });
  scheme.addEventListener("change", () => {
    if (session?.ready && !session.light)
      void api(session)
        .execute("view.dark", { on: scheme.matches })
        .catch(error);
  });
  function open(name, light, initialSlide = 0) {
    const automatic = light === undefined;
    light ??= preferLightEditor(name);
    reset();
    const s = {
      name,
      mode: light ? "light" : "full",
      initialSlide,
      canLight: supportsLight.test(name),
      ready: false,
      dirty: false,
      writes: 0,
      attempts: 0,
      queue: Promise.resolve(),
      recovery: null,
      bindings: new Map(),
      controller: new AbortController(),
      journal: drafts.journal(name),
    };
    session = s;
    byId("library").hidden = true;
    byId("editor").hidden = false;
    setName(s, name);
    setState(s, ui("正在打开…"));
    loading.hidden = false;
    byId("load-light").hidden = light || !s.canLight;
    byId("load-retry").hidden = true;
    byId("load-exit").hidden = false;
    byId("quick").hidden = false;
    for (const id of ["save", "quick", "download"]) byId(id).disabled = true;
    if (light) {
      progress(s, ui("正在打开轻量编辑…"));
      void startLight(s).catch((issue) => failed(s, issue));
      return;
    }
    void startFull(s, automatic).catch((issue) => failed(s, issue));
  }
  async function startFull(s, automatic) {
    // Probe before fetching the engine: software-only clients can edit immediately on xym.
    const name = s.name;
    if (s.canLight) {
      let gl;
      try {
        gl = document.createElement("canvas").getContext("webgl2");
      } catch {}
      const software = gl && automatic && softwareWebGL(gl);
      gl?.getExtension("WEBGL_lose_context")?.loseContext();
      if (!gl || software) {
        let gpu;
        try {
          gpu = await Promise.race([
            navigator.gpu?.requestAdapter(),
            new Promise((resolve) => setTimeout(() => resolve(true), 450)),
          ]);
        } catch {}
        if (!alive(s)) return;
        const fallback = gpu?.info?.isFallbackAdapter ?? gpu?.isFallbackAdapter;
        if (!gpu || (automatic && fallback === true)) {
          if (software) softwarePages = true;
          open(name, true, s.initialSlide);
          return;
        }
      }
    }
    progress(s, ui("正在准备完整画布…"));
    const signal = s.controller.signal;
    s.source = request(urlFor(name), { signal }).then(async (response) => ({
      response,
      bytes: await response.arrayBuffer(),
    }));
    void s.source.catch((issue) => failed(s, issue));
    s.font = import("./assets.js")
      .then(({ engineAsset }) =>
        engineAsset("fonts/NotoSansSC-Regular.ttf", "font/ttf", signal),
      )
      .then((r) => r.blob())
      .catch(() => null);
    const frame = document.createElement("iframe");
    frame.title = ui("幻灯片编辑画布");
    frame.allow = "fullscreen; clipboard-read; clipboard-write";
    frame.allowFullscreen = true;
    const url = new URL("./engine/", import.meta.url);
    url.searchParams.set("host", "parent");
    url.searchParams.set("pac_lang", uiLocale);
    if (author()) url.searchParams.set("author", author());
    s.frame = frame;
    frame.onerror = () => failed(s, new Error(ui("完整画布未能加载。")));
    frame.src = url;
    surface.append(frame);
    waitForEngine(s);
  }
  byId("load-retry").onclick = () => {
    if (session) open(session.name, session.mode === "light", session.initialSlide);
  };
  byId("load-light").onclick = () => {
    if (session?.canLight) open(session.name, true, session.initialSlide);
  };
  byId("load-exit").onclick = leave;
  window.addEventListener("online", () => {
    const s = session;
    if (s?.recovery?.write?.retryable) void save(s).catch(() => {});
  });
  byId("save").onclick = () => {
    void save().catch(error);
  };
  byId("download").onclick = async () => {
    try {
      const s = session;
      if (s.recovery && s.dirty) s.recovery = await snapshot(s);
      if (s.recovery) return downloadRecovery(s);
      if (s.dirty) await save(s);
      if (s.recovery) return downloadRecovery(s);
      downloadBlob(s.name, await (await request(urlFor(s.name))).blob());
    } catch (issue) {
      error(issue);
    }
  };
  async function openCommands() {
    // Commands can open a modal or replace the entire workspace (e.g. slide master).
    focusCanvas(false);
    const { commandDialog } = await import("./commands.js");
    const s = session;
    const exportOffice = async (format, bytes) => {
      const stem = s.name.replace(/\.[^.]+$/, "");
      const query = new URLSearchParams({ format, name: stem + ".pptx" });
      const output = await request("api/export?" + query, {
        method: "POST",
        body: bytes,
      });
      downloadBlob(stem + "." + format, await output.blob());
    };
    await commandDialog(
      api(s),
      modal,
      closeModal,
      () => s.frame.focus(),
      error,
      exportOffice,
    )();
  }
  byId("quick").onclick = () => void openCommands().catch(error);
  byId("back").onclick = async () => {
    const s = session;
    if (!s) return;
    await s.queue;
    if (s.recovery || s.dirty) {
      modal(ui("返回文稿库"), ui("要保存当前文稿再离开吗？"), [
        [ui("继续编辑"), () => {}],
        [
          ui("放弃更改"),
          () => {
            void s.journal.clear();
            leave();
          },
        ],
        [
          ui("保存并返回"),
          async () => {
            if (s.recovery) await save(s);
            else await saveForExit(s);
            if (!s.recovery && !s.dirty) leave();
          },
          true,
        ],
      ]);
    } else leave();
  };
  addEventListener("beforeunload", (event) => {
    if (session?.dirty || session?.writes || session?.recovery) {
      event.preventDefault();
      event.returnValue = "";
    }
  });
  return { open, active: () => Boolean(session) };
}
