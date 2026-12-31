import { $, $$, button, dialog, esc, icon, api, toast, uid } from "./common.js";
import { geometry, layerContent, restoredLayer } from "./versionedLayer.js";
import { bounds, layerName, raster } from "./render.js";

export async function showHistory(state, layer = null) {
  const { doc, session, canvas } = state;
  if (!doc || state.sending || canvas.busy()) return toast("请先结束当前操作。");
  const page = doc.pages.find((p) => p.id === doc.pageId);
  if (layer && !doc.nodes.includes(layer)) return toast("当前图层已更改，请重新选择。");
  const url = "api/projects/" + doc.id + "/history?page=" + page.id + (layer ? "&layer=" + layer.id : "");
  const note = layer
    ? layer.locked
      ? "图层已锁定，可以将旧版本添加为新图层。"
      : "只恢复此图层，保留当前层级、分组和可见性。"
    : "只恢复本页图层和背景，可撤销。对话、评论和生成任务保持不变。";
  const modal = dialog(
    layer ? layerName(layer).slice(0, 40) + " · 图层历史" : page.title + " · 版本记录",
    '<section class="layer-history"><div class="history-preview" aria-live="polite">正在读取记录…</div><aside aria-label="已保存的画布版本"></aside></section>',
    "<small>" +
      note +
      '</small><i class="spacer"></i>' +
      button("copy-version", "CopyPlus", layer ? "添加为新图层" : "另存为新页", "secondary", true) +
      button("restore-version", "History", layer ? "仅恢复此图层" : "恢复当前页", "primary", true),
  );
  modal.dataset.panel = "layer-history";
  const body = $(".layer-history", modal),
    list = $("aside", body),
    frame = $(".history-preview", body);
  const copy = $('[data-act="copy-version"]', modal),
    restore = $('[data-act="restore-version"]', modal);
  const valid = () => body.isConnected && modal.open && doc === state.doc && doc.pageId === page.id;
  const locked = (value) => {
    copy.disabled = value;
    restore.disabled = value || !!layer?.locked;
  };
  const fail = (e) => {
    if (valid()) frame.textContent = e.message || "读取失败，请稍后重试。";
  };
  locked(true);
  try {
    await session.flush();
    if (!valid()) return;
    const { entries, version } = await api(url);
    if (!valid()) return;
    const versions = [
      {
        version,
        updatedAt: doc.updatedAt,
        count: doc.nodes.length,
        geometry: layer ? geometry(layer) : null,
      },
      ...entries,
    ];
    const date = new Intl.DateTimeFormat("zh-CN", {
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });
    list.innerHTML =
      versions
        .map(
          ({ version, updatedAt, count, action, geometry: box }, i) =>
            '<button type="button" data-version="' +
            version +
            '" aria-pressed="false">' +
            icon(i ? "History" : "Clock3", 15) +
            "<span><strong>" +
            (i ? "版本 " + version : layer ? "当前图层" : "当前画布") +
            "</strong><small>" +
            esc(date.format(new Date(updatedAt))) +
            (box
              ? "</small><small>" + box[2] + " × " + box[3] + " · X " + box[0] + " Y " + box[1]
              : " · " + count + " 个图层") +
            "</small>" +
            (action ? "<small>" + esc(action) + "前</small>" : "") +
            "</span></button>",
        )
        .join("") +
      (entries.length
        ? ""
        : layer
          ? "<p>尚无此图层的早期版本。</p>"
          : "<p>保存画布修改后，这里会显示较早的版本。</p>");
    let selected, snapshot;
    const ready = () =>
      valid() &&
      (!layer || doc.nodes.includes(layer)) &&
      version === doc.version &&
      !session.dirty() &&
      !state.sending &&
      !canvas.busy();
    async function choose(button) {
      locked(true);
      selected = button;
      snapshot = null;
      for (const b of $$("button", list)) b.setAttribute("aria-pressed", String(b === button));
      frame.textContent = "正在加载…";
      try {
        const num = Number(button.dataset.version);
        const revision =
          num === version
            ? { nodes: layer ? [layer] : doc.nodes, background: doc.background }
            : await api(url + "&version=" + num);
        if (!valid() || button !== selected) return;
        snapshot = revision;
        const visible = layer
          ? [layerContent(revision.nodes[0])]
          : revision.nodes.filter((node) => !node.hidden);
        frame.style.backgroundColor = revision.background === "auto" ? "" : revision.background;
        if (!visible.length) frame.textContent = "此版本没有可见图层";
        else {
          const { w, h } = bounds(visible);
          const image = await raster(visible, {
            background: revision.background,
            scale: Math.min(2, 1280 / w, 850 / h),
          });
          if (!valid() || button !== selected) return;
          frame.replaceChildren(image);
        }
        locked(num === version);
      } catch (error) {
        if (button === selected) fail(error);
      }
    }
    list.onclick = (e) => {
      const target = e.target.closest("button");
      if (target) choose(target);
    };
    list.onkeydown = (e) => {
      if (!["ArrowDown", "ArrowUp"].includes(e.key)) return;
      e.preventDefault();
      const rows = $$("button", list),
        index = rows.indexOf(selected);
      const target = rows[index + (e.key === "ArrowDown" ? 1 : -1)];
      if (target) {
        target.focus();
        choose(target);
      }
    };
    copy.onclick = () => {
      if (!snapshot || !ready()) return toast("画布已更改，请重新打开版本记录。");
      if (layer) {
        if (doc.nodes.length >= 600) return toast("画布已满，请先移除一些图层。");
        const item = layerContent(snapshot.nodes[0]);
        canvas.add([
          { ...item, id: uid(), name: layerName(item).slice(0, 120) + " · v" + selected.dataset.version },
        ]);
      } else if (!state.pages.copyVersion(snapshot, page.title + " · v" + selected.dataset.version)) return;
      modal.close();
    };
    restore.onclick = () => {
      if (!snapshot || !ready()) return toast("画布已更改，请重新打开版本记录。");
      const { nodes, background } = structuredClone(snapshot);
      if (layer) {
        if (layer.locked || nodes[0]?.id !== layer.id || nodes[0]?.kind !== layer.kind)
          return toast("无法恢复，请重新选择图层。");
        const index = doc.nodes.indexOf(layer);
        canvas.mutate(() => {
          doc.nodes[index] = restoredLayer(layer, nodes[0]);
        });
        canvas.select([layer.id], !layer.hidden);
        modal.close();
        return toast("已恢复图层，按 ⌘ / Ctrl + Z 可撤销。");
      }
      canvas.select([]);
      canvas.mutate(() => {
        doc.nodes = nodes;
        doc.background = background;
      });
      canvas.fit();
      modal.close();
      toast("已恢复本页，按 ⌘ / Ctrl + Z 可撤销。");
    };
    const row = $("button", list);
    row.focus({ preventScroll: true });
    await choose(row);
  } catch (error) {
    fail(error);
  }
}
