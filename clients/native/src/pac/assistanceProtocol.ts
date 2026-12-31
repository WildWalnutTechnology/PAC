import {
  type PacAssistanceLocalRequest,
  type PacAssistanceRequest,
  type PacAssistanceSettingsRequest,
  type PacAssistanceState,
  type PacScreenMode,
  isAssistanceDeviceCode,
  isAssistancePasscode,
  isScreenTargetId,
  normalizeAssistanceContact,
  validateAssistanceSdp,
} from "@t3tools/pac-contracts";

export const assistanceToken = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{43}$/u.test(value);
const code = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9A-HJKMNP-TV-Z]{12}$/u.test(value);

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function assistanceFields(
  value: unknown,
  ...names: string[]
): value is Record<string, unknown> {
  return (
    object(value) &&
    Object.keys(value).length === names.length &&
    names.every((name) => Object.hasOwn(value, name))
  );
}

export function assistanceSettingsRequest(value: unknown): PacAssistanceSettingsRequest | null {
  if (!object(value) || !isScreenTargetId(value.deviceId)) return null;
  const { action, deviceId, revision, access } = value;
  if (action === "read" && assistanceFields(value, "action", "deviceId"))
    return { action, deviceId };
  if (
    action === "forget" &&
    assistanceFields(value, "action", "deviceId", "revision") &&
    assistanceToken(revision)
  )
    return { action, deviceId, revision };
  if (
    action !== "save" ||
    !assistanceFields(value, "action", "deviceId", "revision", "access") ||
    (revision !== null && !assistanceToken(revision))
  )
    return null;
  if (
    assistanceFields(access, "type", "passcode") &&
    access.type === "fixed" &&
    isAssistancePasscode(access.passcode)
  )
    return { action, deviceId, revision, access: { type: "fixed", passcode: access.passcode } };
  if (assistanceFields(access, "type", "email") && access.type === "contact") {
    const email = normalizeAssistanceContact(access.email);
    if (email) return { action, deviceId, revision, access: { type: "contact", email } };
  }
  return null;
}

function description(
  sdp: unknown,
  mode: PacScreenMode,
  direction: "sendonly" | "recvonly",
): sdp is string {
  if (typeof sdp !== "string") return false;
  try {
    validateAssistanceSdp(sdp, mode, direction);
    return true;
  } catch {
    return false;
  }
}

/** The renderer may reference a local setting, but may never supply a network verifier. */
export function assistanceRequest(
  value: unknown,
  mode?: PacScreenMode,
): PacAssistanceLocalRequest | null {
  if (!object(value)) return null;
  const keys = Object.keys(value);
  if (!keys.includes("action")) return null;
  const action = value.action;
  const access = value.access;
  if (action === "create" && keys.includes("deviceId") && isScreenTargetId(value.deviceId)) {
    if (keys.length === 2) return { action, deviceId: value.deviceId };
    if (
      keys.length === 3 &&
      keys.includes("access") &&
      assistanceFields(access, "type", "revision") &&
      access.type === "saved" &&
      assistanceToken(access.revision)
    )
      return {
        action,
        deviceId: value.deviceId,
        access: { type: "saved", revision: access.revision },
      };
    return null;
  }
  if (action === "join" && keys.includes("code")) {
    if (keys.length === 2 && code(value.code)) return { action, code: value.code };
    if (keys.length !== 3 || !keys.includes("access") || !isAssistanceDeviceCode(value.code))
      return null;
    if (assistanceFields(access, "type") && access.type === "contact")
      return { action, code: value.code, access: { type: "contact" } };
    if (
      assistanceFields(access, "type", "passcode") &&
      access.type === "fixed" &&
      isAssistancePasscode(access.passcode)
    )
      return { action, code: value.code, access: { type: "fixed", passcode: access.passcode } };
    return null;
  }
  if (!keys.includes("token") || !assistanceToken(value.token)) return null;
  if (keys.length === 2 && (action === "poll" || action === "end"))
    return { action, token: value.token };
  if (
    action === "approve" &&
    keys.length === 4 &&
    keys.includes("mode") &&
    keys.includes("files") &&
    value.mode === "control" &&
    value.files === true
  )
    return { action, token: value.token, mode: "control", files: true };
  if (keys.length !== 3) return null;
  if (
    action === "approve" &&
    keys.includes("mode") &&
    (value.mode === "control" || value.mode === "view")
  )
    return { action, token: value.token, mode: value.mode };
  if (
    (action === "offer" || action === "answer") &&
    keys.includes("sdp") &&
    mode &&
    description(value.sdp, mode, action === "offer" ? "sendonly" : "recvonly")
  )
    return { action, token: value.token, sdp: value.sdp };
  return null;
}

function iceUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 512) return false;
  const match =
    /^(stuns?|turns?):([a-zA-Z0-9.-]+|\[[0-9a-fA-F:]+\])(?::([0-9]{1,5}))?(\?transport=(?:udp|tcp))?$/u.exec(
      value,
    );
  if (!match || (match[4] && !match[1]?.startsWith("turn"))) return false;
  const host = match[2];
  if (!host || (match[3] && (+match[3] < 1 || +match[3] > 65535))) return false;
  if (host.startsWith("[")) return URL.canParse(`https://${host}/`);
  return host
    .split(".")
    .every((part) => /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/u.test(part));
}

const printable = (value: unknown): value is string =>
  typeof value === "string" && /^[\x20-\x7e]{1,512}$/u.test(value);

type IceServer = NonNullable<PacAssistanceState["iceServers"]>[number];

function iceServers(value: unknown): readonly IceServer[] | null {
  if (!Array.isArray(value) || value.length > 3) return null;
  const result: IceServer[] = [];
  for (const server of value) {
    if (
      !object(server) ||
      !Array.isArray(server.urls) ||
      !server.urls.length ||
      server.urls.length > 2 ||
      !server.urls.every(iceUrl)
    )
      return null;
    const { urls, username, credential } = server;
    if (username === undefined && credential === undefined) result.push({ urls });
    else if (printable(username) && printable(credential))
      result.push({ urls, username, credential });
    else return null;
  }
  return result;
}

export const assistanceEnded: PacAssistanceState = { phase: "ended", expiresAt: 0 };

/** The account API may include extra fields. Only return explicitly validated signal data. */
export function assistanceState(
  value: unknown,
  request: PacAssistanceRequest,
  host: boolean,
): PacAssistanceState | null {
  if (!object(value)) return null;
  const { phase, expiresAt, mode, guestEmail, sdp } = value;
  const files = Object.hasOwn(value, "files");
  if (
    files &&
    (value.files !== true || mode !== "control" || (phase !== "approved" && phase !== "connected"))
  )
    return null;
  if (phase === "ended" && expiresAt === 0) return assistanceEnded;
  if (phase !== "waiting" && phase !== "requested" && phase !== "approved" && phase !== "connected")
    return null;
  if (typeof expiresAt !== "number" || !Number.isSafeInteger(expiresAt) || expiresAt <= 0)
    return null;
  if (request.action === "create") {
    const validCode = request.access ? isAssistanceDeviceCode : code;
    return phase === "waiting" && validCode(value.code) && assistanceToken(value.token)
      ? { phase, expiresAt, code: value.code, token: value.token }
      : null;
  }
  if (request.action === "join")
    return phase === "requested" && assistanceToken(value.token)
      ? { phase, expiresAt, token: value.token }
      : null;
  if (phase === "waiting") return host ? { phase, expiresAt } : null;
  if (
    host &&
    (typeof guestEmail !== "string" ||
      guestEmail.length > 320 ||
      !/^[^\s@\x00-\x1f]+@[^\s@\x00-\x1f]+$/u.test(guestEmail))
  )
    return null;
  const peer = host && typeof guestEmail === "string" ? { guestEmail } : {};
  if (phase === "requested") return { phase, expiresAt, ...peer };
  if (mode !== "view" && mode !== "control") return null;
  const servers = phase === "approved" ? iceServers(value.iceServers) : [];
  if (
    servers === null ||
    (phase === "approved" && !servers.length) ||
    (sdp !== undefined &&
      (request.action !== "poll" ||
        (host && phase !== "connected") ||
        !description(sdp, mode, host ? "recvonly" : "sendonly")))
  )
    return null;
  return {
    phase,
    expiresAt,
    mode,
    ...peer,
    ...(files ? { files: true } : {}),
    ...(servers.length ? { iceServers: servers } : {}),
    ...(sdp === undefined ? {} : { sdp }),
  };
}
