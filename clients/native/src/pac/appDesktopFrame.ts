import type { Rectangle, WebContents } from "electron";

/** Sample only the App desktop region of this renderer, in device-independent pixels. */
export async function captureAppDesktopFrame(
  page: WebContents,
  rect: Rectangle,
): Promise<string | null> {
  const frame = await page.capturePage(rect);
  if (frame.isEmpty()) return null;
  const { width, height } = frame.getSize();
  // The sidebar card is 16:9. Bound both axes for tall chat panels as well as wide desktops.
  const scale = Math.min(1, 480 / width, 270 / height);
  const thumb =
    scale === 1
      ? frame
      : frame.resize({
          width: Math.max(1, Math.round(width * scale)),
          height: Math.max(1, Math.round(height * scale)),
        });
  return "data:image/jpeg;base64," + thumb.toJPEG(74).toString("base64");
}
