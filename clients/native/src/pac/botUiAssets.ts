// ACO owns the session document and API. Its Vite entry may predate the
// editor bridge used by this PAC App. Keep the bundled entry and CSS together.
export function botUiAssets(names: ReadonlySet<string>, html: string) {
  const entry = html.match(/<script\b[^>]*\bsrc="\.\/assets\/(index-[\w-]+\.js)"/)?.[1];
  const styles = [
    ...html.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*href="\.\/assets\/([\w.-]+\.css)"/g),
  ];
  const css = styles.length === 1 ? styles[0]?.[1] : undefined;
  const complete = entry && css && names.has(entry) && names.has(css);
  return (name: string, frameUrl: string, origin: string) => {
    if (names.has(name)) return name;
    if (!complete || !frameUrl.startsWith(origin + "/pac/omb/~s/")) return undefined;
    if (/^index-[\w-]+\.js$/.test(name)) return entry;
    if (/^(?:PhoneAppDialog|index)-[\w-]+\.css$/.test(name)) return css;
    return undefined;
  };
}
