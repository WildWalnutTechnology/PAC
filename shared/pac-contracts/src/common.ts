/**
 * Shared by every domain: the protocol version and the error body. Every route in this package is
 * served by the runtime the App is connected to (127.0.0.1:3773 on the cloud computer, reached
 * through the SSH port forward), authenticated with the server session. JSON bodies, UTF-8. Errors are
 * HTTP 4xx/5xx with a `PacError` body.
 */

/** Bumped when a route changes incompatibly; `GET /pac/system` reports the runtime's. */
export const PAC_PROTOCOL_VERSION = 2;

export interface PacError {
  /** Machine code, e.g. "not_found", "conflict", "outside_home", "unauthorized". */
  error: string;
  /** Original diagnostic, independent of the caller's language. */
  message: string;
  /** Display text for an interactive user who supplied Accept-Language. */
  localizedMessage?: string;
  details?: unknown;
}
