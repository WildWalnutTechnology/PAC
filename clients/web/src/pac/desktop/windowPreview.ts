import { pacBridge } from "../account/pacAccountStore";

function visibleWindow(frame: HTMLElement) {
  const rect = frame.getBoundingClientRect();
  const x = Math.ceil(rect.left);
  const y = Math.ceil(rect.top);
  const right = Math.floor(rect.right);
  const bottom = Math.floor(rect.bottom);
  if (
    x < 0 ||
    y < 0 ||
    right > window.innerWidth ||
    bottom > window.innerHeight ||
    right <= x ||
    bottom <= y
  )
    return null;
  for (const horizontal of [0.05, 0.5, 0.95]) {
    for (const vertical of [0.05, 0.5, 0.95]) {
      if (
        !frame.contains(
          document.elementFromPoint(x + (right - x) * horizontal, y + (bottom - y) * vertical),
        )
      )
        return null;
    }
  }
  return { x, y, width: right - x, height: bottom - y };
}

export async function captureSpaceWindow(frame: HTMLElement | null): Promise<string | null> {
  const capture = pacBridge()?.captureAppDesktopFrame;
  if (!frame || !capture) return null;
  const bounds = visibleWindow(frame);
  if (!bounds) return null;
  const screenshot = await capture(bounds).catch(() => null);
  const current = visibleWindow(frame);
  if (
    !current ||
    Object.keys(bounds).some(
      (key) => bounds[key as keyof typeof bounds] !== current[key as keyof typeof bounds],
    )
  )
    return null;
  return screenshot?.startsWith("data:image/jpeg;base64,") ? screenshot : null;
}
