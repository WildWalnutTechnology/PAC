/** The user folders declared by the Everything and VLC Linux app manifests. */
export const NATIVE_DESKTOP_FOLDERS = [
  "Desktop",
  "Documents",
  "Downloads",
  "Music",
  "Pictures",
  "Videos",
];

export function isNativeDesktopPath(path: string) {
  const parts = path.split("/");
  return (
    NATIVE_DESKTOP_FOLDERS.includes(parts[0] ?? "") &&
    !/[\\\0]/.test(path) &&
    parts.every((part) => part !== "" && part !== "." && part !== "..")
  );
}

const VLC_MEDIA =
  /\.(3g[2p]|aac|ac3|aiff?|alac|amr|ape|asf|avi|divx|dts|dv|f4v|flac|flv|m2ts?|m3u8?|m4[abvp]|mka|mkv|mov|mp[1-4]|mpe?g|mpv|mts|mxf|oga|ogg|ogm|ogv|opus|pls|ra|rmvb?|spx|ts|vob|wav|webm|wma|wmv|wv|xspf)$/i;

export function nativeFileApp(path: string, directory: boolean) {
  if (!isNativeDesktopPath(path)) return undefined;
  if (directory) return { appId: "pac.everything", title: "Everything" };
  if (VLC_MEDIA.test(path)) return { appId: "pac.vlc", title: "VLC" };
  return undefined;
}
