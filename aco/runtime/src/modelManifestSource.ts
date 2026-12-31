/** ACO and its personal Bot can use only the administrator's explicitly selected catalog. */
export function modelManifestSource(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const source = URL.parse(value);
  if (
    !source ||
    source.protocol !== "https:" ||
    source.username ||
    source.password ||
    source.search ||
    source.hash
  ) {
    return undefined;
  }
  return source.href;
}
