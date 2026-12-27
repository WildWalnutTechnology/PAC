const audio = /\.(wav|mp3|m4a|aac|ogg|oga|flac)$/i;

export function audioTarget(href) {
  if (typeof href !== "string" || !href.startsWith("pac-app:pac.files?")) return null;
  const target = new URLSearchParams(href.slice(href.indexOf("?") + 1)).get("target");
  return target && audio.test(target) ? target : null;
}

export function audioAsset(src) {
  return typeof src === "string" && /^api\/assets\/[a-f0-9]{32}\.(wav|mp3|m4a|aac|ogg|oga|flac)$/.test(src)
    ? src.slice("api/assets/".length) : null;
}
