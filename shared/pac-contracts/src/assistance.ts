import type { PacScreenMode } from "./remoteScreen.ts";

export const isAssistancePasscode = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[!-~]{8,64}$/u.test(value) &&
  /[a-zA-Z]/u.test(value) &&
  /[0-9]/u.test(value);

export const isAssistanceDeviceCode = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9A-F]{16}$/u.test(value);

/** An address book for the helper. It contains no one-time code, passcode or grant. */
export const ASSISTANCE_FAVORITE_LIMIT = 32;
export const ASSISTANCE_NAME_LIMIT = 32;

export const isAssistanceName = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= ASSISTANCE_NAME_LIMIT &&
  value.trim() === value &&
  !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value);

export interface PacAssistanceFavorite {
  readonly code: string;
  readonly name: string;
}

export interface PacAssistanceFavorites {
  readonly revision: string | null;
  readonly items: readonly PacAssistanceFavorite[];
}

export type PacAssistanceFavoritesRequest =
  | { readonly action: "list" }
  | { readonly action: "remove"; readonly code: string; readonly revision: string }
  | ({ readonly action: "save"; readonly revision: string | null } & PacAssistanceFavorite);

export function normalizeAssistanceContact(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  if (email.length > 254) return null;
  const [local, domain, extra] = email.split("@");
  if (!local || local.length > 64 || !domain || extra !== undefined) return null;
  const labels = domain.split(".");
  return local.split(".").every((part) => /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+$/u.test(part)) &&
    labels.length > 1 &&
    (labels.at(-1)?.length ?? 0) >= 2 &&
    labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(label))
    ? email
    : null;
}

type Contact = { readonly type: "contact"; readonly email: string };
type FixedPasscode = { readonly type: "fixed"; readonly passcode: string };
type FixedVerifier = { readonly type: "fixed"; readonly verifier: string };
type RequestContact = { readonly type: "contact" };

/** Only opaque revisions and contact names can be read back from the host's local settings. */
export type PacAssistanceSettings = {
  readonly revision: string;
  readonly code: string;
  readonly access: { readonly type: "fixed" } | Contact;
} | null;

export type PacAssistanceSettingsRequest =
  | { readonly action: "read"; readonly deviceId: string }
  | { readonly action: "forget"; readonly deviceId: string; readonly revision: string }
  | {
      readonly action: "save";
      readonly deviceId: string;
      readonly revision: string | null;
      readonly access: FixedPasscode | Contact;
    };

/** A one-time connection negotiated by two signed-in PAC Apps. Never an account credential. */
type AssistanceRequest<Host, Guest> =
  | { readonly action: "create"; readonly deviceId: string; readonly access?: Host }
  | { readonly action: "join"; readonly code: string; readonly access?: Guest }
  | { readonly action: "poll" | "end"; readonly token: string }
  | {
      readonly action: "approve";
      readonly token: string;
      readonly mode: PacScreenMode;
      readonly files?: never;
    }
  | {
      readonly action: "approve";
      readonly token: string;
      readonly mode: "control";
      readonly files: true;
    }
  | { readonly action: "offer" | "answer"; readonly token: string; readonly sdp: string };

/** Local IPC only. Passcodes are converted to device-specific verifiers before network I/O. */
export type PacAssistanceLocalRequest = AssistanceRequest<
  { readonly type: "saved"; readonly revision: string },
  FixedPasscode | RequestContact
>;

export type PacAssistanceRequest = AssistanceRequest<
  FixedVerifier | Contact,
  FixedVerifier | RequestContact
>;

export interface PacAssistanceState {
  readonly phase: "waiting" | "requested" | "approved" | "connected" | "ended";
  /** Epoch milliseconds, or zero after the session has ended. */
  readonly expiresAt: number;
  readonly token?: string;
  readonly code?: string;
  readonly guestEmail?: string;
  readonly mode?: PacScreenMode;
  /** Only an explicit opt-in while approving control permits the second ordered channel. */
  readonly files?: true;
  readonly iceServers?: readonly {
    readonly urls: readonly string[];
    readonly username?: string;
    readonly credential?: string;
  }[];
  readonly sdp?: string;
}

/** Reject extra media or a role change before installing any remote transport description. */
export function validateAssistanceSdp(
  sdp: string,
  mode: PacScreenMode,
  direction: "sendonly" | "recvonly",
) {
  const reject = (): never => {
    throw new Error("Invalid assistance description");
  };
  if (typeof sdp !== "string" || sdp.length > 64 * 1024 || !/^v=0\r?\n/u.test(sdp)) reject();
  const lines = sdp.replace(/\r?\n$/u, "").split(/\r?\n/u);
  if (lines.length > 768) reject();
  let section: "session" | "video" | "application" = "session";
  let directions = 0;
  let stream: string | undefined;
  let ports = 0;
  for (const line of lines) {
    if (!/^[a-z]=[ -~]{1,4094}$/u.test(line)) reject();
    if (line.startsWith("m=")) {
      if (
        section === "session" &&
        /^m=video [1-9]\d{0,4} UDP\/TLS\/RTP\/SAVPF(?: \d+)+$/u.test(line)
      ) {
        section = "video";
      } else if (
        section === "video" &&
        mode === "control" &&
        /^m=application [1-9]\d{0,4} UDP\/DTLS\/SCTP webrtc-datachannel$/u.test(line)
      ) {
        section = "application";
      } else reject();
    } else if (/^a=(sendonly|recvonly|sendrecv|inactive)/iu.test(line)) {
      if (section !== "video" || line !== "a=" + direction || ++directions !== 1) reject();
    } else if (/^a=(?:ssrc:\d+ )?msid:/iu.test(line)) {
      const label = line.slice(line.toLowerCase().indexOf("msid:") + 5);
      if (section !== "video" || direction !== "sendonly" || !label || (stream && label !== stream))
        reject();
      stream = label;
    } else if (/^a=sctp-port:/iu.test(line)) {
      if (section !== "application" || !/^a=sctp-port:[1-9]\d{0,4}$/u.test(line) || ++ports !== 1)
        reject();
    } else if (/^a=(?:dcmap|dcsa|sctpmap):/iu.test(line)) {
      reject();
    }
  }
  if (directions !== 1 || (mode === "control" ? ports !== 1 : section !== "video")) reject();
  if (
    !lines.some((line) => /^a=fingerprint:sha-256 (?:[\da-f]{2}:){31}[\da-f]{2}$/iu.test(line)) ||
    !lines.some((line) => /^a=ice-ufrag:[A-Za-z0-9+/]{4,256}$/u.test(line)) ||
    !lines.some((line) => /^a=ice-pwd:[A-Za-z0-9+/]{22,256}$/u.test(line))
  )
    reject();
}
