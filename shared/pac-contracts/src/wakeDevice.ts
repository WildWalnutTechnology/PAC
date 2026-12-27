export const PAC_WAKE_RESULTS = [
  "sent",
  "invalid",
  "unavailable",
  "online",
  "rate-limited",
  "failed",
] as const;

export type PacWakeResult = (typeof PAC_WAKE_RESULTS)[number];

export type PacWakeHelperAction = "read" | "allow" | "forget";
export type PacWakeHelperState =
  | { readonly status: "enabled"; readonly mac: string }
  | { readonly status: "disabled" | "unavailable" | "failed" };

/** Accept unicast adapters only. Local administration of the address is allowed. */
export function normalizeWakeMac(input: unknown): string | null {
  if (typeof input !== "string" || input.length > 24) return null;
  const value = input.trim();
  if (!/^(?:[a-f\d]{12}|[a-f\d]{2}([:-])[a-f\d]{2}(?:\1[a-f\d]{2}){4})$/iu.test(value)) {
    return null;
  }
  const bytes = value.match(/[a-f\d]{2}/giu);
  if (!bytes?.[0] || Number.parseInt(bytes[0], 16) & 1 || bytes.every((b) => b === "00")) {
    return null;
  }
  return bytes.join(":").toUpperCase();
}
