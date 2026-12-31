import { audioAccept, isAudio } from "./assetTypes.js";
import { restoreAgentMedia } from "./agentMedia.js";
import { cameraMenu } from "./cameraMoves.js";
import { showSentReferences } from "./referenceOrder.js";
import { frameIndices } from "./videoPanel.js";
import { activeMedia, batchCounts, restoreSelection } from "./mediaModels.js";
import { authoringMenu, switchAuthoring } from "./authoring.js";
import { openPdf } from "./pdfReference.js";
import { fromConversation } from "./threadSkill.js";
import { mountOverview } from "./overview.js";
import { mountMarks } from "./marks.js";
import { mountGenerators } from "./generators.js";
import { validTypeFace } from "./typeFace.js";
import { mountSources } from "./references.js";
import { referenceMime } from "./referenceData.js";
import { dictate } from "./dictation.js";
import { createPacAppBridge } from "./sdk/browser.js";
import { $, api, ask, clamp, dialog, isVideo, mediaURL, menu, storage, toast, uid } from "./common.js";
import { editProjectBrand } from "./projectBrand.js";
import { mountPages } from "./pages.js";
import { photoTools, runPhotoTool } from "./photoTools.js";
import { imageTools, runImageTool } from "./imageTools.js";
import { pickKit, flushKits, needsKitPicker } from "./kits.js";
import { showAssistant, watchReview } from "./personal.js";
import { showClips, showNewYear } from "./explore.js";
import {
  chooseToolSource,
  extendVideo,
  openMoreTools,
  shareProject,
  generatorSettings,
} from "./workspace.js";
import { works } from "./creative.js";
import {
  addRef,
  importingReferences,
  referenceProblem,
  compose,
  configure,
  modeMenu,
  newDraft,
  providerMenu,
  preferences,
  resizeInput,
  settings,
} from "./composer.js";
import { showInspiration } from "./inspiration.js";
import { commands } from "./commands.js";
import { showRecipe } from "./skills.js";
import { assetNode, layerName, upload } from "./render.js";
import { createProject, projectURL, projects, session, updateProject } from "./session.js";
import {
  gallery,
  renderIdeas,
  nav,
  pickAsset,
  populateAssets,
  projectMenu,
  refreshProjects,
  renderHome,
  showWork,
  toggleBookmark,
} from "./home.js";
import { createCanvas } from "./canvas.js";
import { createJobs, gateway } from "./jobs.js";
import { contextMenu, renderMessages, saveStatus, selection, setPanel, studio } from "./studio.js";
import { preview } from "./editors.js";
import { openTalking } from "./talking.js";
import { help, selectionAsset, studioActions } from "./actions.js";
import { attachmentSources } from "./attachmentSources.js";
import { itemEditor, itemOptions, prepareItem, fetchLibrary, drawLibrary } from "./library.js";

const pac = createPacAppBridge({ appId: "pac.art" });
const state = {
  updateProposalModels() {
    if (state.doc) renderMessages(state);
  },
  page: "home",
  library: [],
  projects: [],
  projectFilter: "all",
  search: "",
  category: "全部",
  savedOnly: false,
  draft: newDraft(),
  loading: false,
  caps: null,
  doc: null,
  session: null,
  canvas: null,
  sending: false,
};
state.actions = { run, direct, page, newProject };
state.onPage = () => {
  state.exitRefMode?.();
  target(state.doc?.id, true);
  state.generators?.pageChanged();
  state.sources?.refresh();
  state.marks?.close();
  state.overview?.refresh();
};
const jobs = createJobs(state, openProject, refresh);
const suggestions = commands(state, openRecipe);
state.openChat = () => setPanel(state, "chat", true);
state.reviewReferences = (m) => showInspiration(state, m);
state.answer = async (last, prompt, options = {}) => {
  if (!state.doc || state.sending || !state.doc.messages.includes(last)) return;
  const d = state.draft;
  const refs = d.refs.length || d.ignoreRef ? d.refs : (last.refs ?? []);
  const input = {
    ...newDraft(),
    instanceId: d.instanceId,
    model: d.model,
    refs,
    prompt,
    ignoreRef: d.ignoreRef,
    answerTo: last.id,
    ...options,
  };
  return jobs.submit(input);
};
const doStudio = studioActions(state, { direct, run, jobs, pac, newProject, place, askFiles, report });
const fail = (error) => toast(error.message || "操作失败，请稍后再试。");
const modal = $("#modal"),
  files = $("#files");
const system = matchMedia("(prefers-color-scheme: dark)");
let fileTarget,
  fileSlot,
  generation = 0;

function applyTheme() {
  const theme = storage.get("theme", "auto");
  document.documentElement.dataset.theme = theme === "auto" ? (system.matches ? "dark" : "light") : theme;
}
system.addEventListener("change", applyTheme);
applyTheme();
function report() {
  const { doc, canvas, page } = state;
  const list = canvas?.picked() ?? [];
  const context = doc
    ? {
        target: doc.id,
        title: doc.title,
        selection: {
          kind: "layers",
          ids: list.map((n) => n.id),
          revision: doc.version,
          summary: [
            doc.pages?.find((p) => p.id === doc.pageId)?.title,
            list.map(layerName).join("、") || "整个画布",
          ]
            .filter(Boolean)
            .join(" · ")
            .slice(0, 300),
        },
      }
    : { title: "PAC Art", page };
  pac.reportContext(context);
  return context;
}
async function refresh() {
  if (state.loading) return;
  state.loading = true;
  if (modal.open && modal.dataset.panel === "settings") settings(state);
  try {
    const caps = await api(gateway, { signal: AbortSignal.timeout(30000) });
    state.caps = caps.standalone
      ? null
      : {
          ...caps,
          selection: restoreSelection(caps, state.caps),
          agentMedia: restoreAgentMedia(caps, state.caps),
        };
  } catch {
    state.caps = null;
  }
  state.loading = false;
  configure(state);
  compose(state);
  if (state.doc) {
    renderMessages(state);
    if (state.canvas) selection(state, state.canvas.picked());
  }
  if (modal.open && modal.dataset.panel === "settings") settings(state);
}
function openRecipe(id) {
  showRecipe(
    id,
    async (input) => {
      if (!state.doc && state.page !== "home") await page("home");
      direct(input);
      await jobs.submit();
    },
    state.doc || state.page === "home" ? state.draft : null,
  );
}
function direct(input, dock = false) {
  suggestions.close();
  const prev = state.draft;
  if (dock && state.doc && state.panel !== "dock") {
    state.dockSolo = state.panel === "closed";
    state.conversationDraft = prev;
    state.focus = false;
    state.maximized = false;
  }
  if (!dock) state.conversationDraft = null;
  state.draft = { ...newDraft(), instanceId: prev.instanceId, model: prev.model, ...structuredClone(input) };
  configure(state);
  if (state.doc) setPanel(state, dock && input.kind !== "chat" ? "dock" : "chat", true);
  else {
    $("#page").scrollTop = 0;
    compose(state, true);
  }
}
async function leave(discard = false) {
  if (state.sending) throw Error("正在提交，请等任务返回编号。");
  state.stopVoice?.();
  await flushKits(state);
  state.kitSession = null;
  if (state.session && !discard) await state.session.flush();
  state.exitRefMode?.();
  suggestions.close();
  jobs.detach();
  state.stopDates?.();
  state.stopReview?.();
  state.stopReview = null;
  state.marks?.dispose();
  state.marks = null;
  state.overview?.dispose();
  state.overview = null;
  state.pages?.dispose();
  state.pages = null;
  state.sources = null;
  state.generators?.dispose();
  state.generators = null;
  state.canvas?.close();
  state.session?.close();
  Object.assign(state, { doc: null, canvas: null, session: null });
  modal.close();
}
function target(id, replace = false) {
  const url = new URL(location.href);
  url.searchParams.delete("target");
  url.searchParams.delete("art_page");
  url.searchParams.delete("art_view");
  if (id) {
    url.searchParams.set("pac_target", id);
    if (state.doc?.pageId) url.searchParams.set("art_page", state.doc.pageId);
  } else {
    url.searchParams.delete("pac_target");
    if (state.page !== "home") url.searchParams.set("art_view", state.page);
  }
  if (url.href === location.href) return;
  if (replace) history.replaceState(history.state, "", url);
  else history.pushState(null, "", url);
}
async function page(next = "home", replace = false) {
  const request = ++generation;
  const inStudio = !!state.doc;
  await leave();
  if (request !== generation) return;
  if (inStudio) {
    state.draft = newDraft();
    configure(state);
  }
  if (state.page !== next) {
    state.search = "";
    state.projectFilter = "all";
  }
  state.page = next;
  document.title = "PAC Art";
  target(null, replace);
  report();
  const list = await projects().catch((error) => {
    fail(error);
    return [];
  });
  if (request !== generation) return;
  state.projects = list;
  await renderHome(state);
  const account = $(".art-account");
  if (account)
    api("api/personal/profile")
      .then((profile) => {
        if (!account.isConnected || !profile.version) return;
        state.profile = { name: profile.name, avatar: profile.avatar };
        $("span", account).textContent = profile.name;
        if (profile.avatar) $("img", account).src = mediaURL(profile.avatar);
      })
      .catch(() => {});
}
async function openProject(input, starting = false, discard = false, replace = false) {
  if (state.sending && !starting) throw Error("正在提交，请稍候。");
  const request = ++generation;
  const doc = typeof input === "string" ? await api(projectURL(input)) : input;
  if (request !== generation) return;
  if (!starting) await leave(discard);
  else state.stopDates?.();
  if (request !== generation) return;
  state.doc = doc;
  state.conversationDraft = null;
  state.focus = !!(
    (starting && state.draft.kind === "chat") ||
    (!starting &&
      (doc.pages?.length ?? 1) === 1 &&
      !doc.nodes.length &&
      doc.messages.some((m) => m.job?.kind === "chat") &&
      !doc.messages.some((m) => m.job && m.job.kind !== "chat"))
  );
  state.trayClosed = storage.get("hide-refs-" + doc.id, false);
  state.tray = !state.trayClosed && innerWidth > 1180 && doc.messages.some((m) => m.refs?.length);
  state.maximized = false;
  state.chatId = storage.get("chat-" + doc.id, doc.messages.at(-1)?.conversation ?? "default");
  if (!starting) state.draft = newDraft();
  configure(state);
  target(doc.id, replace);
  studio(doc);
  setPanel(state, innerWidth <= 760 && !starting && !state.focus ? "closed" : "chat");
  state.session = session(doc, (status, error) => {
    if (status === "reload") {
      jobs.detach();
      state.canvas.reset();
      state.pages?.refresh();
      state.generators?.pageChanged();
      compose(state);
      renderMessages(state);
      jobs.restore();
      status = "saved";
    }
    state.overview?.refresh();
    saveStatus(state, status, error);
    report();
  });
  state.canvas = createCanvas(doc, {
    selection: (list) => {
      selection(state, list);
      state.marks?.position();
      state.overview?.refresh();
      report();
    },
    mark: (node, world) => state.marks?.point(node, world),
    pointed: (n) => {
      const d = state.draft;
      if (d.kind !== "chat" || state.panel !== "chat" || state.sending) return;
      if (d.autoRef) d.refs = d.refs.filter((id) => id !== d.autoRef);
      delete d.autoRef;
      if (
        n &&
        !n.hidden &&
        !n.crop &&
        !n.angle &&
        !n.flipX &&
        !n.flipY &&
        (n.opacity ?? 1) === 1 &&
        !d.refs.includes(n.asset) &&
        d.refs.length < 10
      ) {
        d.autoRef = n.asset;
        d.refs.push(n.asset);
      }
      compose(state);
    },
    change: () => {
      state.session.mark();
      state.sources?.refresh();
    },
    action: (name, n) => (n?.asset ? preview(n.asset, layerName(n)) : run(name).catch(fail)),
    context: (anchor) => contextMenu(anchor, state, (name) => run(name, anchor)),
  });
  state.canvas.setTool("select");
  state.pages = mountPages(state);
  state.sources = mountSources(state, { place });
  state.generators = mountGenerators(state);
  state.marks = mountMarks(state);
  state.overview = mountOverview(state);
  state.stopReview = watchReview(state);
  saveStatus(state, state.session.dirty() ? "saving" : "saved");
  report();
  jobs.restore();
}
async function newProject(data = {}) {
  if (state.sending) throw Error("正在提交，请稍候。");
  await state.session?.flush();
  await openProject(await createProject(data));
}
async function projectAction(name, id) {
  const doc = await api(projectURL(id));
  if (name === "rename") {
    const title = await ask("项目名称", "", doc.title);
    if (!title) return;
    await updateProject({ ...doc, title });
  } else if (name === "star") await updateProject({ ...doc, starred: !doc.starred });
  else if (name === "archive") await updateProject({ ...doc, archived: !doc.archived });
  else if (name === "clone")
    return newProject({
      ...doc,
      starred: false,
      archived: false,
      title: doc.title.slice(0, 110) + " · 副本",
    });
  else if (name === "remove") {
    if (
      !(await ask(
        "永久删除项目",
        "删除「" + doc.title + "」后无法恢复。已上传的素材仍会保留。",
        undefined,
        "删除",
      ))
    )
      return;
    await api(projectURL(id), { method: "DELETE", data: { version: doc.version } });
  }
  await page(state.page);
}

function askFiles(to, slot) {
  fileSlot = slot;
  modal.close();
  fileTarget = to;
  files.accept =
    "image/png,image/jpeg,image/webp,image/gif" +
    (to === "ref" &&
    state.draft.kind !== "chat" &&
    !(state.draft.kind === "video" && activeMedia(state.draft, state.caps)?.maxReferenceVideos)
      ? ""
      : ",video/mp4,video/webm,video/quicktime,.mov") +
    (to === "ref" && state.draft.kind === "video" && activeMedia(state.draft, state.caps)?.maxReferenceAudios
      ? "," + audioAccept
      : "") +
    (to === "library" ? "" : ",application/pdf,.pdf");
  if (slot?.type)
    files.accept =
      slot.type === "video"
        ? "video/mp4,video/webm,video/quicktime,.mov"
        : slot.type === "audio"
          ? audioAccept
          : "image/png,image/jpeg,image/webp,image/gif";
  files.multiple = !["start", "end"].includes(slot?.type);
  files.value = "";
  files.click();
}
async function place(asset, title, prompt, point, vector) {
  const doc = state.doc;
  const pageId = doc?.pageId;
  const node = await assetNode(asset, title || (isVideo(asset) ? "视频" : "图片"), prompt);
  if (doc !== state.doc) return;
  if (vector) node.vector = structuredClone(vector);
  if (!doc) return newProject({ title: title || "素材创作", nodes: [node] });
  state.canvas.addToPage([node], pageId, point);
}
const isPdfFile = (file) => file.type === "application/pdf" || /\.pdf$/i.test(file.name);
async function handleFiles(input, to, point, slot) {
  if (!input.length) return;
  if (to !== "ref" || [...input].every(isPdfFile)) return readFiles(input, to, point, slot);
  return importingReferences(state, (current) => readFiles(input, to, point, slot, current));
}
async function readFiles(input, to, point, slot, current = () => true) {
  const doc = state.doc;
  const pageId = doc?.pageId;
  const nodes = [];
  let x = 0;
  if (to === "ref" && input.length > 70) toast("一次最多读取 70 份参考素材，超出的文件未导入。");
  for (const file of [...input].slice(0, to === "ref" ? 70 : 24)) {
    if (state.doc !== doc || !current()) return;
    const audio = isAudio(file.name) || file.type.startsWith("audio/");
    if (to === "ref" && !isPdfFile(file)) {
      const type = audio
        ? "input.wav"
        : file.type.startsWith("video/") || /\.(webm|mov|mp4)$/i.test(file.name)
          ? "input.mp4"
          : "input.png";
      const problem = referenceProblem(state, type, slot);
      if (problem) {
        toast(problem);
        continue;
      }
    }
    if (to === "ref" && state.draft.kind === "video" && audio) {
      if (!activeMedia(state.draft, state.caps)?.maxReferenceAudios) {
        toast("请选择支持参考音频的视频模型。");
        continue;
      }
      try {
        const { id } = await api("api/attachments", { method: "POST", binary: file });
        if (doc !== state.doc || !current()) return;
        const problem = referenceProblem(state, id, slot);
        if (problem) {
          toast(problem);
          continue;
        }
        state.sources?.remember({
          source: "file",
          asset: id,
          type: "audio",
          title: file.name.slice(0, 240) || "参考音频",
        });
        addRef(state, id, slot);
      } catch (error) {
        fail(error);
      }
      continue;
    }
    if (to === "ref" && state.draft.kind === "image" && file.type.startsWith("video/")) {
      toast("参考素材请选择图片。");
      continue;
    }
    try {
      if (to !== "library" && isPdfFile(file)) {
        await openPdf(state, file, place, point);
        continue;
      }
      const id = await upload(file);
      if (state.doc !== doc || !current()) return;
      const problem = to === "ref" && referenceProblem(state, id, slot);
      if (problem) {
        toast(problem);
        continue;
      }
      if (doc && to !== "library")
        state.sources?.remember({
          source: "file",
          asset: id,
          type: isVideo(id) ? "video" : "image",
          title: file.name.slice(0, 240) || "上传文件",
        });
      if (to === "ref") {
        addRef(state, id, slot);
        continue;
      }
      if (to === "library") continue;
      const node = await assetNode(id, file.name);
      node.x = x;
      x += node.w + 36;
      nodes.push(node);
    } catch (error) {
      fail(error);
    }
  }
  if (state.doc !== doc) return;
  if (to === "library") return $("#gallery") ? gallery(state) : populateAssets();
  if (nodes.length && !doc) return newProject({ title: nodes[0].name.slice(0, 100), nodes });
  if (nodes.length) state.canvas.addToPage(nodes, pageId, point);
}
function mode(kind) {
  switchAuthoring(
    state.draft,
    kind,
    (input, next) => direct(input, state.panel === "dock" && next !== "chat"),
    state.caps,
  );
}
async function run(action, anchor, id, index, event) {
  const d = state.draft;
  const work = works.find((w) => w.key === id);
  if (state.doc && Object.hasOwn(photoTools, action)) return runPhotoTool(action, state, direct);
  if (state.doc && state.canvas.picked().length === 1 && ["upscale", "remove-bg"].includes(action))
    return runPhotoTool(action === "upscale" ? "clarify" : "cutout", state, direct);
  if (
    state.doc &&
    (action === "edit-elements" ||
      (!["quick-edit", "crop"].includes(action) && imageTools.some(([key]) => key === action)))
  )
    return runImageTool(action, state, { run, direct });
  if (action !== "voice") state.stopVoice?.();
  if (state.sources && anchor?.closest?.(".workspace-sources")) return state.sources.toggle(action);
  switch (action) {
    case "talking":
    case "talking-command":
      return openTalking(state, selectionAsset, action === "talking-command");
    case "voice":
      return dictate(state, anchor);
    case "dismiss-tips":
      storage.set("hide-tips", true);
      $(".art-tips")?.remove();
      return;
    case "project-view":
      storage.set("project-list", !storage.get("project-list", false));
      return renderHome(state);
    case "return-chat":
      if (state.panel === "dock") await run("close-dock");
      $("#prompt")?.focus();
      return;
    case "comments":
      if (state.panel === "dock") await run("close-dock");
      return state.pages?.toggleComments();
    case "comment-list":
      return state.pages?.toggleList();
    case "share":
      return shareProject(state, run);
    case "open-mention":
      if (state.panel === "closed") state.openChat();
      return suggestions.begin("@");
    case "mark-image":
      if (state.panel === "dock") await run("close-dock");
      state.canvas.setTool("mark");
      return toast("点击图片添加标记，可拖动调整位置。按 Esc 退出标记。");
    case "minimap":
    case "generated-files":
      return state.overview?.toggle(action);
    case "arti":
      return showAssistant(state, anchor, state.actions);
    case "project-brand":
      await flushKits(state);
      return editProjectBrand(state, () => compose(state), id ? { id } : null);
    case "skip-brand":
      d.skipProjectBrand = !d.skipProjectBrand;
      return compose(state, true);
    case "kit-picker":
      return pickKit(state, state.actions);
    case "pinterest":
    case "clips":
      return showClips(state, action, state.actions);
    case "generation-count":
      return menu(
        anchor,
        batchCounts.map((n) => [n + " 张", "", n, (d.count || 1) === n]),
        (n) => {
          d.count = n;
          compose(state, true);
        },
      );
    case "camera-moves":
      return cameraMenu(anchor, state, () => compose(state, true));
    case "generation-options":
      return generatorSettings(state, anchor);
    case "generators": {
      menu(
        anchor,
        [
          ["图像生成", "ImagePlus", "image", "A"],
          ["视频生成", "Clapperboard", "video", "S"],
          ["音频生成", "AudioLines", "audio"],
          ["字体生成", "Type", "type-studio"],
        ],
        (key) => run(key, anchor),
      );
      const popup = $("#menu");
      popup.classList.add("generator-popup");
      anchor.setAttribute("aria-expanded", "true");
      popup.onbeforetoggle = (event) => {
        if (event.newState !== "closed") return;
        popup.classList.remove("generator-popup");
        anchor.setAttribute("aria-expanded", "false");
        popup.onbeforetoggle = null;
      };
      const rect = anchor.getBoundingClientRect();
      popup.style.left =
        clamp(rect.left + rect.width / 2 - popup.offsetWidth / 2, 6, innerWidth - popup.offsetWidth - 6) +
        "px";
      popup.style.top = Math.max(6, rect.top - popup.offsetHeight - 1) + "px";
      return;
    }
    case "audio": {
      const doc = state.doc;
      const { openAudioStudio } = await import("./audioStudio.js");
      if (!doc || doc !== state.doc) return;
      const sources = state.sources;
      return openAudioStudio(state, async (ref) => {
        if (doc !== state.doc) throw Error("请返回原项目。");
        await sources.select("references", true);
        sources.remember(ref);
        await state.session.flush();
      });
    }
    case "type-studio": {
      const doc = state.doc;
      const { openTypeStudio } = await import("./typeStudio.js");
      if (doc && state.doc === doc) return openTypeStudio(state);
      return;
    }
    case "video-edit":
      return extendVideo(state, direct, "video-to-video");
    case "extend":
      return extendVideo(state, direct);
    case "drawing":
      if (state.panel === "dock") await run("close-dock");
      return menu(
        anchor,
        [
          ["标记", "MapPin", "mark", "M"],
          ["画笔", "Pencil", "path", "P"],
          ["文字", "Type", "text", "T"],
          ["矩形", "Square", "rect", "R"],
          ["椭圆", "Circle", "ellipse", "O"],
          ["直线", "Minus", "line", "L"],
          ["画板", "Frame", "frame", "F"],
          ["抓手", "Hand", "hand", "H"],
        ],
        state.canvas.setTool,
      );
    case "source-tool":
      return chooseToolSource(state, id);
    case "media-mode":
      return mode(d.kind === "video" ? "chat" : "video");
    case "full":
      return toast("画布已满，请新建项目。");
    case "home":
      return page();
    case "projects":
      return page("projects");
    case "page":
      return page(id);
    case "collapse": {
      const el = $("#home");
      if (innerWidth <= 760) el.classList.toggle("expanded");
      else storage.set("collapsed", el.classList.toggle("collapsed"));
      return;
    }
    case "new":
      return newProject();
    case "open":
      return openProject(id);
    case "project-more":
      return projectMenu(
        anchor,
        state.projects.find((p) => p.id === id),
        projectAction,
      );
    case "filter":
      state.search = "";
      state.projectFilter = id;
      return renderHome(state);
    case "save-copy": {
      if (state.sending) throw Error("请等任务提交完成。");
      return openProject(await state.session.copy(), false, true);
    }
    case "reload":
      if (await ask("载入最新版本", "尚未保存的本地改动会丢失。", undefined, "载入"))
        return openProject(state.doc.id, false, true);
      return;
    case "done":
      modal.close();
      return;
    case "theme":
      return menu(
        anchor,
        [
          ["跟随系统", "Monitor", "auto"],
          ["浅色", "Sun", "light"],
          ["深色", "Moon", "dark"],
        ].map(([label, glyph, key]) => [label, glyph, key, key === storage.get("theme", "auto")]),
        (value) => {
          storage.set("theme", value);
          applyTheme();
        },
      );
    case "help":
      return help();
    case "settings":
      return settings(state);
    case "refresh":
      return refresh();
    case "mode":
      return authoringMenu(anchor, d, mode);
    case "mode-settings":
      return modeMenu(anchor, state, mode, () =>
        itemEditor(state, { type: "skill", kind: d.kind, prompt: d.prompt }),
      );
    case "thread-skill":
      return fromConversation(state, id);
    case "clear-pin":
      if (d.mediaPins) delete d.mediaPins[anchor.dataset.kind];
      return compose(state, true);
    case "clear-model":
      if (d.beforeModel) {
        Object.assign(d, d.beforeModel);
        delete d.beforeModel;
        configure(state);
      }
      return compose(state, true);
    case "create-skill":
      await newProject({ title: "创建个人技能" });
      state.focus = true;
      return direct({ kind: "chat", skill: { id: "skill-creator" } });
    case "choose-skill":
      state.draft.prompt = "/";
      compose(state, true);
      return suggestions.update($("#prompt"));
    case "new-item":
      return itemEditor(state, { type: id });
    case "item-options":
      return itemOptions(
        state,
        anchor,
        state.library.find((item) => item.id === id),
      );
    case "apply-item": {
      const item = state.library.find((item) => item.id === id);
      if (needsKitPicker(item, d, state.doc, state.caps)) return pickKit(state, state.actions, item);
      const prepared = prepareItem(item, d, undefined, state.caps, state.doc);
      modal.close();
      if (!state.doc && state.page !== "home") await page("home");
      return direct(prepared, state.panel === "dock");
    }
    case "recipe":
      return openRecipe(id);
    case "remove-skill":
      delete d.skill;
      if (d.authoring === "film") delete d.authoring;
      delete d.answerTo;
      delete d.stage;
      delete d.prototypePage;
      delete d.guide;
      if (state.doc) renderMessages(state);
      delete d.title;
      return compose(state, true);
    case "preferences":
      return preferences(anchor, state, () => settings(state));
    case "provider":
      return providerMenu(anchor, state, () => settings(state));
    case "add-menu":
      return menu(
        anchor,
        [
          ["上传文件", "Upload", "attach"],
          ["技能", "ScrollText", "slash", "/"],
          ["连接器", "Blocks", "connections"],
          ["添加资产", "Shapes", "kit-picker"],
          ["引用参考", "AtSign", "at", "@"],
          ["我的素材", "Images", "mention"],
          ["创作模式", "CircleUserRound", "mode-settings"],
          ["连接设置", "Settings2", "settings"],
        ],
        (action) =>
          action === "slash" || action === "at"
            ? suggestions.begin(action === "slash" ? "/" : "@")
            : run(action, anchor),
      );
    case "connections":
      return menu(
        anchor,
        [
          ["品牌套件", "Shapes", "kit-picker"],
          ["灵感采集", "Bookmark", "clips"],
          ["Pinterest", "Pin", "pinterest"],
          ["ACO 服务", "Settings2", "settings"],
        ],
        (key) => run(key, anchor),
      );
    case "video-library":
      if (state.sources) {
        state.kitPanelCategory = "character";
        return state.sources.select("kits", true);
      }
      return pickKit(state, state.actions, "character");
    case "swap-frames": {
      const [a, b] = frameIndices(d);
      if (b !== undefined) [d.refs[a], d.refs[b]] = [d.refs[b], d.refs[a]];
      return compose(state, true);
    }
    case "attach":
      return attachmentSources(
        state,
        anchor,
        anchor?.dataset.refType
          ? { type: anchor.dataset.refType, group: anchor.dataset.refGroup }
          : undefined,
        askFiles,
        selectionAsset,
      );
    case "library-upload":
      return askFiles("library");
    case "mention":
      return pickAsset(state, true);
    case "remove-ref":
      if (d.autoRef === d.refs[index]) delete d.autoRef;
      if (d.kind === "video" && frameIndices(d).includes(index)) {
        if (d.tailOnly) delete d.tailOnly;
        else if (d.frameInput === "frames" && frameIndices(d).length === 2 && index === frameIndices(d)[0])
          d.tailOnly = true;
      }
      d.refs.splice(index, 1);
      d.skill?.roles?.splice(index, 1);
      d.skill?.names?.splice(index, 1);
      d.ignoreRef = true;
      delete d.patch;
      return compose(state, true);
    case "discover": {
      const m = state.doc?.messages.find((m) => m.id === id);
      if (m) return state.reviewReferences(m);
      return;
    }
    case "sent-references":
      return showSentReferences(state.doc?.messages.find((m) => m.id === id && m.role === "user")?.refs);
    case "choose-ref":
      modal.close();
      return addRef(state, id);
    case "asset":
      if (isAudio(id))
        return dialog(
          "参考音频",
          '<audio controls src="api/attachments/' + encodeURIComponent(id) + '"></audio>',
        );
      return preview(id, isVideo(id) ? "视频素材" : "图片素材", true);
    case "place":
      modal.close();
      return place(id);
    case "send":
      suggestions.close();
      return jobs.submit();
    case "idea":
      return index ? renderIdeas(index) : showNewYear();
    case "close-ideas":
      return renderIdeas();
    case "fill-idea":
      renderIdeas();
      return direct({ kind: "chat", skill: { id }, refs: d.refs, prompt: d.prompt || anchor.dataset.hint });
    case "more-tools":
      return openMoreTools(anchor);
    case "quick": {
      if (state.page !== "home") await page("home");
      if (id === "web") return openRecipe("web");
      if (id === "extend") return extendVideo(state, direct);
      if (Object.hasOwn(photoTools, id)) return chooseToolSource(state, id);
      const kind = id === "layout" ? "chat" : id === "animate" ? "video" : id === "edit" ? "image" : id;
      if (id === "edit") return chooseToolSource(state, "region");
      direct({
        kind,
        prompt:
          id === "layout"
            ? "用可编辑图层排版一张 800 × 1000 的海报，主题是"
            : id === "animate"
              ? "以此为首帧，"
              : "",
      });
      if (id === "animate") return pickAsset(state, true);
      return;
    }
    case "bookmark":
      toggleBookmark(id);
      return gallery(state);
    case "bookmarks":
    case "explore":
      state.savedOnly = action === "bookmarks";
      return gallery(state);
    case "category":
      state.category = id;
      return gallery(state);
    case "example":
      return showWork(work);
    case "place-example": {
      const res = await api(work.src, { raw: true });
      const asset = await upload(await res.blob());
      modal.close();
      return place(asset, work.title, work.prompt);
    }
    case "use-example":
      modal.close();
      if (state.page !== "home") await page("home");
      return direct({ kind: work.kind, ratio: work.ratio, prompt: work.prompt });
    default:
      return doStudio(action, anchor, id, index, event);
  }
}

// Native light-dismiss can close the popover before the trigger receives click.
let closingTools;
document.addEventListener(
  "pointerdown",
  (e) => {
    closingTools = e.target.closest('[data-act="more-tools"][aria-expanded=true]');
  },
  true,
);
document.addEventListener("click", (e) => {
  const anchor = e.target.closest("button[data-act]");
  if (!anchor || anchor.disabled || anchor.onclick) return;
  if (anchor === closingTools && e.detail) {
    closingTools = null;
    $("#menu").hidePopover();
    return;
  }
  const { act, id, index } = anchor.dataset;
  run(act, anchor, id, Number(index), e).catch(fail);
});
document.addEventListener("input", (e) => {
  if (e.target.id === "prompt") {
    state.draft.prompt = e.target.value;
    if (state.panel === "dock") state.generators?.debounce();
    resizeInput(e.target);
    if (!e.isComposing) suggestions.update(e.target).catch(fail);
  }
  if (e.target.closest(".project-search") && state.page === "projects" && !state.doc) {
    state.search = e.target.value;
    refreshProjects(state);
  }
});
document.addEventListener("change", (e) => {
  const { field, prop, shared } = e.target.dataset;
  if (shared && state.doc) {
    const msg = state.doc.messages.find((row) => row.id === shared && row.job?.kind === "chat");
    if (!msg) return;
    msg.shared = e.target.checked;
    state.session.mark();
    renderMessages(state);
    return;
  }
  const value = e.target.value;
  if (e.target === files) return handleFiles(files.files, fileTarget, undefined, fileSlot).catch(fail);
  if (prop && state.canvas) {
    if (value === "") return selection(state, state.canvas.picked());
    const input = e.target;
    const next = input.type === "color" ? value : clamp(Number(value), Number(input.min), Number(input.max));
    return state.canvas.styleProperty(prop, prop === "opacity" ? next / 100 : next);
  }
  if (!field || field === "itemKind") return;
  if (field === "font") {
    if (value === "generate") {
      selection(state, state.canvas.picked());
      e.target.value = $("option[selected]", e.target)?.value || "sans";
      return run("type-studio", e.target).catch(fail);
    }
    if (value.startsWith("face:")) {
      const typeFace = JSON.parse(value.slice(5));
      if (validTypeFace(typeFace)) state.canvas.patch({ typeFace });
      return;
    }
    return state.canvas.patch({ font: value, typeFace: undefined });
  }
  state.draft[field] = value;
  if (field === "instanceId" || field === "model") {
    if (field === "instanceId") state.draft.model = "";
    configure(state);
    storage.set("instance", state.draft.instanceId);
    storage.set("model", state.draft.model);
    settings(state);
  }
  compose(state);
});
document.addEventListener("keydown", (e) => {
  if (e.isComposing || modal.open) return;
  if (state.stopVoice && e.key === "Escape") {
    e.preventDefault();
    state.stopVoice();
    return;
  }
  if (state.stopVoice && e.target.id === "prompt") return;
  if (e.key === "Escape" && $(".ideas.open") && !$(":popover-open")) {
    renderIdeas();
    return;
  }
  const preview = $("#prototype-view");
  if (preview && e.key === "Escape" && !$(":popover-open") && !e.target.closest("#chat")) {
    e.preventDefault();
    if (preview.hasAttribute("data-full")) $("[data-act=proto-full]", preview).click();
    else preview.remove();
    return;
  }
  if (e.target.id === "prompt" && suggestions.key(e)) {
    e.preventDefault();
    return;
  }
  if (
    e.key === "Escape" &&
    state.doc &&
    state.panel === "dock" &&
    !$(":popover-open") &&
    !e.defaultPrevented
  ) {
    e.preventDefault();
    run("close-dock").catch(fail);
    return;
  }
  if (e.target.id === "prompt" && e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    jobs.submit().catch(fail);
  }
  if (state.doc && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
    e.preventDefault();
    state.session.flush().catch(fail);
  }
});
document.addEventListener("compositionend", (e) => {
  if (e.target.id === "prompt") suggestions.update(e.target).catch(fail);
});
document.addEventListener("pac-typefaces-change", () => {
  if (state.canvas) selection(state, state.canvas.picked());
});
const typeMime = "application/x-pac-typeface";
document.addEventListener("dragover", (e) => {
  if (e.dataTransfer.types.some((t) => t === "Files" || t === referenceMime || t === typeMime))
    e.preventDefault();
});
document.addEventListener("drop", (e) => {
  if (e.defaultPrevented) return;
  if (state.canvas && e.dataTransfer.types.includes(typeMime)) {
    e.preventDefault();
    if (modal.open || !e.target.closest("#viewport")) return;
    try {
      const typeFace = JSON.parse(e.dataTransfer.getData(typeMime));
      if (!validTypeFace(typeFace)) throw Error("字体格式不正确。");
      const id = e.target.closest("[data-node]")?.dataset.node;
      const layer = state.doc.nodes.find((n) => n.id === id);
      if (layer?.kind === "text" && !layer.locked) {
        state.canvas.select([id]);
        state.canvas.patch({ typeFace });
      } else
        state.canvas.add(
          [
            {
              id: uid(),
              kind: "text",
              x: 0,
              y: 0,
              w: 540,
              h: 96,
              text: "Design Studio",
              fontSize: 52,
              color: "#202022",
              typeFace,
            },
          ],
          state.canvas.point(e),
          false,
        );
    } catch (error) {
      fail(error);
    }
    return;
  }
  if (state.sources && e.dataTransfer.types.includes(referenceMime)) {
    e.preventDefault();
    if (modal.open) return;
    const point = e.target.closest("#viewport") ? state.canvas.point(e) : null;
    try {
      const payload = JSON.parse(e.dataTransfer.getData(referenceMime));
      state.sources.drop(payload, point).catch(fail);
    } catch {
      toast("此项无法作为参考。");
    }
    return;
  }
  if (!e.dataTransfer.files.length) return;
  e.preventDefault();
  if (modal.open || $("#kits-page")) return;
  const view = e.target.closest("#viewport");
  const target = view
    ? "canvas"
    : state.page === "assets" && !state.doc
      ? "library"
      : e.target.closest("#compose")
        ? "ref"
        : "canvas";
  handleFiles(e.dataTransfer.files, target, view ? state.canvas.point(e) : undefined).catch(fail);
});
document.addEventListener("paste", (e) => {
  if (modal.open || $("#kits-page") || e.defaultPrevented) return;
  if (e.clipboardData.files.length && (!e.target.closest("input,textarea") || e.target.id === "prompt")) {
    e.preventDefault();
    return handleFiles(e.clipboardData.files, e.target.id === "prompt" ? "ref" : "canvas").catch(fail);
  }
  if (state.doc && !e.target.closest("input,textarea")) {
    e.preventDefault();
    state.canvas.command("paste");
  }
});
window.addEventListener("beforeunload", (e) => {
  if (state.sending || state.session?.dirty() || state.kitSession?.dirty()) {
    e.preventDefault();
    e.returnValue = true;
  }
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    state.stopVoice?.();
    state.session?.flush().catch(fail);
  }
});
window.addEventListener("pagehide", () => state.stopVoice?.());
const events = new EventSource("api/events");
events.addEventListener("library", () => {
  if ($("#kits-page") || $(".kit-shelf")) state.kitSession?.sync().catch(fail);
  if ($("#saved-list"))
    fetchLibrary(state)
      .then(() => drawLibrary(state))
      .catch(fail);
});
events.addEventListener("changed", (e) => {
  const { id, version, removed } = JSON.parse(e.data);
  if (state.doc?.id === id) {
    if (removed) state.session.lost();
    else state.session.sync(version, () => state.canvas.busy() || state.sending).catch(fail);
  } else if (!state.doc && state.page === "projects") {
    projects()
      .then((list) => {
        state.projects = list;
        refreshProjects(state);
      })
      .catch(fail);
  }
});
// PAC host navigation and browser history must not create another history entry.
// Retain host query parameters and only accept known views or existing page IDs.
async function restoreLocation() {
  const params = new URL(location.href).searchParams;
  const id = params.get("pac_target") || params.get("target");
  const requestedPage = params.get("art_page");
  const view = params.get("art_view");
  if (!id) return page(Object.hasOwn(nav, view) ? view : "home", true);
  if (state.doc?.id !== id) await openProject(id, false, false, true);
  if (state.doc?.id !== id) return;
  if (requestedPage && state.doc.pages.some((p) => p.id === requestedPage))
    state.pages.activate(requestedPage);
  target(id, true);
}
window.addEventListener("popstate", () => {
  restoreLocation().catch((error) => {
    target(state.doc?.id, true);
    fail(error);
  });
});
pac.onNavigate((id) => {
  if (id !== state.doc?.id) (id ? openProject(id, false, false, true) : page("home", true)).catch(fail);
});
void refresh();
try {
  await restoreLocation();
} catch (error) {
  fail(error);
  await page("home", true);
}
pac.announceReady({ navigate: true });
