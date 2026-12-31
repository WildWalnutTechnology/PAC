import { $, icon, onPanelClose } from "./common.js";

// Anchor a non-destructive edit to the current canvas. The canvas stays inert
// while its preview replaces the selected layer, even as the window resizes.
export function besideLayer(modal, viewer, node) {
  const stage = $("#stage");
  viewer.classList.add("beside-layer");
  const label = document.createElement("div");
  label.className = "layer-size";
  label.innerHTML =
    icon("Image", 13) +
    "<span>图片</span><small>" +
    Math.round(node.w) +
    " × " +
    Math.round(node.h) +
    "</small>";
  viewer.prepend(label);
  const position = () => {
    const b = stage.getBoundingClientRect();
    const compact = b.width < 560;
    modal.classList.toggle("layer-compact", compact);
    modal.style.setProperty("--layer-mid", (compact ? innerWidth / 2 : b.left + b.width / 2) + "px");
    modal.style.setProperty("--layer-room", (compact ? innerWidth : b.width) + "px");
  };
  const observer = new ResizeObserver(position);
  observer.observe(stage);
  observer.observe(document.documentElement);
  onPanelClose(modal, viewer, () => observer.disconnect());
  position();
}

export function imagePanel(ui, node, tool) {
  const { modal, panel, stage, action } = ui;
  const container = stage.parentElement;
  container.dataset.layerTool = tool;
  const sidebar = document.createElement("div");
  sidebar.className = "layer-sidebar";
  const head = $(".dialog-head", modal);
  const footer = $("footer", modal);
  const close = $('[data-act="close"]', head);
  head.insertBefore(action("reset"), close);
  const cancel = document.createElement("button");
  cancel.textContent = "取消";
  cancel.className = "secondary";
  cancel.onclick = () => modal.close();
  footer.prepend(cancel);
  sidebar.append(head, panel, footer);
  container.append(sidebar);
  besideLayer(modal, stage, node);
  return { sidebar, head, footer, close };
}
