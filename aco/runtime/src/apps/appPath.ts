// Keep desktop routes owned by PAC. Only an exact first segment is reserved.
const reserved = new Set(
  (
    "api ws oauth mcp pac pair share chat files bots apps tasks desktop settings onboarding space " +
    "memory computers create new draft linked issues pull-requests usage workflows approve-agent " +
    "connect-agent connect guest projects threads welcome assets pac-icons static login logout auth " +
    "admin app-center downloads health favicon robots cdn-cgi"
  ).split(" "),
);

/** Canonical routing key shared by the app gateway and control-plane client. */
export function isAppPathSlug(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 32 &&
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) &&
    !reserved.has(value)
  );
}
