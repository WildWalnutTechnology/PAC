/** Canonical uncompressed P-256 public key. The Mac verifies possession before offering to remember it. */
export function isScreenControllerKey(value: unknown): value is string {
  if (typeof value !== "string" || value.length !== 87) return false;
  const raw = Buffer.from(value, "base64url");
  return raw.length === 65 && raw[0] === 4 && raw.toString("base64url") === value;
}
