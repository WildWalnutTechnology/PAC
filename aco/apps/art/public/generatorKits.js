import { $, $$, icon, toast } from "./common.js";
import { kitMedia, kitReference } from "./kitData.js";

// Hold ordered selections separately from both the editable kit and the
// generator draft. Only the confirmation action can transfer references.
export function generatorKits(root, state, request, finish) {
  const chosen = new Set();
  const header = $(".kit-browser h1", root);
  const search = document.createElement("button");
  search.dataset.kit = "search-files";
  search.title = "搜索全部文件";
  search.setAttribute("aria-label", search.title);
  search.innerHTML = icon("Search", 15);
  header.append(search);
  const footer = document.createElement("footer");
  footer.className = "kit-approval";
  footer.innerHTML =
    '<button class="secondary" data-kit="cancel-media">取消</button><button class="primary" data-kit="confirm-media" disabled>添加到生成器</button>';
  root.append(footer);
  root.classList.add("kit-choosing");
  const confirm = $("[data-kit=confirm-media]", footer);
  function paint() {
    const ids = [...chosen];
    const problem = request.problem(ids);
    confirm.disabled = !chosen.size || !!problem;
    confirm.textContent = "添加到生成器" + (chosen.size ? " (" + chosen.size + ")" : "");
    confirm.title = problem || confirm.textContent;
    for (const b of $$("[data-pick-file]", root)) {
      const asset = b.dataset.pickFile;
      const checked = chosen.has(asset);
      const disabled = checked ? null : request.problem(request.single ? [asset] : [...ids, asset]);
      b.setAttribute("aria-checked", String(checked));
      b.disabled = !!disabled;
      b.title = disabled || b.getAttribute("aria-label");
      const tick = $(".media-tick", b);
      tick.innerHTML = checked ? icon("Check", 12) : "";
    }
  }
  function bind(item) {
    if (!request.current()) return finish();
    for (const b of $$('[data-kit="reference"]', root)) {
      const group = item?.kit?.sections[Number(b.closest("[data-group]")?.dataset.group)];
      const ref = item && kitReference(item, group, Number(b.closest("[data-entry]")?.dataset.entry));
      b.draggable = false;
      if (!ref?.asset || !["video", "image", "audio"].includes(ref.type)) {
        b.disabled = true;
        continue;
      }
      b.dataset.pickFile = ref.asset;
      b.setAttribute("aria-label", "选择" + ref.title);
      b.setAttribute("role", "checkbox");
      b.insertAdjacentHTML("beforeend", '<span class="media-tick" aria-hidden="true"></span>');
    }
    for (const entry of $$(".kit-choose img, .kit-choose video", root)) entry.draggable = false;
    paint();
  }
  async function run(button, flush) {
    const key = button.dataset.kit;
    if (!request.current()) return finish();
    if (key === "cancel-media") return finish();
    if (key === "search-files") {
      await flush();
      if (root.isConnected && request.current()) return request.search(finish);
      return;
    }
    if (key === "confirm-media") {
      await flush();
      if (!request.current() || !root.isConnected) return finish();
      const available = new Set(
        state.library.flatMap((item) => kitMedia(item, true).map((row) => row.asset)),
      );
      for (const id of chosen) {
        if (!available.has(id)) {
          chosen.delete(id);
          paint();
          return toast("素材已更新，请重新确认。");
        }
      }
      const ids = [...chosen];
      const problem = request.problem(ids);
      if (problem || !ids.length) {
        paint();
        return toast(problem || "请先勾选参考素材。");
      }
      finish();
      request.apply(ids);
      return;
    }
    const asset = button.dataset.pickFile;
    if (!asset) return;
    if (!chosen.delete(asset)) {
      if (request.single) chosen.clear();
      chosen.add(asset);
    }
    paint();
  }
  return {
    bind,
    run,
    handles: (key) => ["reference", "confirm-media", "cancel-media", "search-files"].includes(key),
    refresh() {
      if (!request.current()) finish();
      else paint();
    },
    remove() {
      root.classList.remove("kit-choosing");
      search.remove();
      footer.remove();
      chosen.clear();
    },
  };
}
