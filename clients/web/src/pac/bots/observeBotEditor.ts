import { observeResize } from "~/lib/observeResize";

// A nonzero height removes the frame's textarea. An editor hidden by a
// dialog or clipped outside the conversation still has an offsetHeight.
export function observeBotEditor(editor: HTMLElement, reserve: (height: number) => void) {
  let last = -1;
  let inView = false;
  const measure = () => {
    const height =
      inView && getComputedStyle(editor).visibility === "visible" ? editor.offsetHeight : 0;
    if (last !== height) {
      last = height;
      reserve(height);
    }
  };
  const observer = new IntersectionObserver((entries) => {
    const box = entries.at(-1)?.intersectionRect;
    inView = !!box && box.width > 0 && box.height > 0;
    measure();
  });
  observer.observe(editor);
  const visibility = new MutationObserver(measure);
  visibility.observe(editor, { attributeFilter: ["style"] });
  const release = observeResize(editor, measure);
  return () => {
    observer.disconnect();
    observer.takeRecords();
    visibility.disconnect();
    release();
    reserve(0);
  };
}
