// PAC can present a desktop user agent in an iPhone WebView. Preserve the
// installed iPad shell even if the URL was copied from a phone.
export function isBoardPhone(ua, layout, shortSide, touch) {
  if (/iPad/i.test(ua)) return false;
  if (layout === "phone" || /PAC-iPhone\//i.test(ua)) return true;
  if (/Macintosh|Windows NT|CrOS|X11/i.test(ua)) return false;
  return /iPhone|iPod/i.test(ua) || (touch && shortSide > 0 && shortSide <= 500);
}
