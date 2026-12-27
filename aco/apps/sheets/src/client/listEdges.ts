import "./listEdges.css";

// 滚动条只在内容溢出时出现。换页、筛选和屏幕旋转都需要重新测量滚动边缘。
export function observeListEdges(box: HTMLElement | null) {
  if (!box) return;
  const measure = () => {
    box.toggleAttribute("data-above", box.scrollTop > 1);
    box.toggleAttribute("data-below", box.scrollTop + box.clientHeight < box.scrollHeight - 1);
  };
  const size = new ResizeObserver(measure);
  size.observe(box);
  const content = new MutationObserver(measure);
  content.observe(box, { childList: true, subtree: true, characterData: true });
  box.addEventListener("scroll", measure, { passive: true });
  measure();
  return () => {
    box.removeEventListener("scroll", measure);
    size.disconnect();
    content.disconnect();
  };
}
