// The phone owns navigation. A narrow iPad can open a light editor without
// changing its library or asking the host to remove its Back button.
export function isSlidesPhone() {
  const ua = globalThis.navigator?.userAgent ?? "";
  if (/iPad/i.test(ua)) return false;
  if (new URLSearchParams(location.search).get("pac_layout") === "phone" || /iPhone|iPod/i.test(ua)) return true;
  if (/Macintosh|Windows NT|CrOS|X11/i.test(ua) || typeof screen === "undefined") return false;
  const shortSide = Math.min(screen.width, screen.height);
  return shortSide > 0 && shortSide <= 500 && matchMedia("(any-pointer: coarse)").matches;
}
