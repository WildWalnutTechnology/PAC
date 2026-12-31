export function isDesignPhone(ua: string, layout: string | null, coarse: boolean, shortSide: number) {
  if (/iPad/i.test(ua)) return false
  if (layout === 'phone' || /PAC-iPhone\//i.test(ua)) return true
  if (/Macintosh|Windows NT|CrOS|X11/i.test(ua)) return false
  return /iPhone|iPod/i.test(ua) || (coarse && shortSide > 0 && shortSide <= 500)
}

export function phoneLayout() {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false
  return isDesignPhone(
    navigator.userAgent,
    new URLSearchParams(window.location.search).get('pac_layout'),
    window.matchMedia?.('(any-pointer: coarse)').matches ?? false,
    typeof screen === 'undefined' ? Infinity : Math.min(screen.width, screen.height),
  )
}
