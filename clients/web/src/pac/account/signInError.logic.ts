/**
 * Why signing in stopped, as the sign-in screen words it. Current hosts send `errorKind` with the
 * error; this reads the text of hosts that predate it, and anything else is shown as it came.
 */
export type SignInErrorKind =
  | "browser"
  | "stale"
  | "expired"
  | "code"
  | "unreachable"
  | "intercepted"
  | "session"
  | "other";

export function signInErrorKind(error: string): SignInErrorKind {
  if (error === "The browser could not be opened.") return "browser";
  if (error.startsWith("That sign-in was started earlier")) return "stale";
  // The control plane's answer to a code that is too old, already used, or from another attempt.
  if (error.includes("登录码无效或已过期")) return "expired";
  if (error.startsWith("PAC could not be reached")) return "unreachable";
  if (error.includes("answered with a page instead of data")) return "intercepted";
  if (error === "Sign in to PAC first." || error.includes("请先登录")) return "session";
  return "other";
}
