import { json, type PacHttpRoute } from "../module.ts";
import { isRecord, PacHttpError, readBoundedJson } from "../util.ts";

type Fields = Record<string, unknown>;
export type MailRequest = (action: string, body: Fields) => Promise<Fields>;

const fields = new Map<string, string[]>([
  ["status", []],
  ["list", ["folder", "unreadOnly", "limit", "query", "cursor"]],
  ["read", ["id", "offset", "limit"]],
  ["mark", ["id", "unread"]],
  ["delete", ["id"]],
  ["send", ["requestId", "to", "text", "subject", "attachments"]],
  ["reply", ["requestId", "to", "text", "id", "attachments"]],
  ["attachment", ["id", "index"]],
]);

// Files from a human file picker contain bytes. Never interpret a browser string as a path on ACO.
export async function desktopMail(call: MailRequest, value: unknown) {
  if (!isRecord(value) || typeof value.action !== "string" || !fields.has(value.action)) {
    throw new PacHttpError(400, "invalid_argument", "Unknown mail action.");
  }
  const body: Fields = {};
  for (const key of fields.get(value.action) ?? []) {
    if (Object.hasOwn(value, key)) body[key] = value[key];
  }
  if (["send", "reply", "delete", "mark"].includes(value.action)) {
    if (typeof value.address !== "string" || !value.address.includes("@")) {
      throw new PacHttpError(409, "mail_changed", "Check the current mailbox before continuing.");
    }
    body.expectedAddress = value.address;
  }
  if (
    body.attachments !== undefined &&
    (!Array.isArray(body.attachments) ||
      body.attachments.some(
        (file) => !isRecord(file) || typeof file.data !== "string" || typeof file.name !== "string",
      ))
  ) {
    throw new PacHttpError(400, "invalid_argument", "Choose a file to attach.");
  }
  const result = await call(value.action, body);
  return value.action === "read" || value.action === "list"
    ? { ...result, untrustedContent: true }
    : result;
}

export function mailRoute(call: MailRequest): PacHttpRoute {
  return {
    method: "POST",
    path: "/pac/mail",
    auth: "session",
    async handle(request, { caller }) {
      if (caller.kind !== "user")
        throw new PacHttpError(403, "forbidden", "Open Mail from the owner's desktop.");
      if (!/^application\/json(?:;|$)/i.test(request.headers.get("content-type") ?? ""))
        throw new PacHttpError(415, "invalid_argument", "Expected JSON.");
      const input = await readBoundedJson(request, 7 * 1024 * 1024);
      const result = await desktopMail(call, input);
      return json(result, 200, { "cache-control": "no-store" });
    },
  };
}
