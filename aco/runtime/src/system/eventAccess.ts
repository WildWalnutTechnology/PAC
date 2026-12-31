// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- A short-lived, user-confirmed support request to one fixed PAC endpoint.
import * as NodeCrypto from "node:crypto";

import {
  SYSTEM,
  type PacEventHistory,
  type PacFeedbackPreview,
  type PacSystemEvent,
} from "@t3tools/pac-contracts";
import { botCapabilitiesForThread } from "../bots/capabilities.ts";
import { localCliAuthorized } from "../cliToken.ts";
import { json, type PacHttpRoute, type PacRequestContext, type PacTool } from "../module.ts";
import { isRecord, PacHttpError, readBoundedJson } from "../util.ts";
import type { SystemEvents } from "./events.ts";

function row(e: PacSystemEvent) {
  return e.kind !== "update"
    ? [e.at, e.kind].join(" ")
    : [e.at, "update", e.target, e.phase, e.previous ? "previous=" + e.previous : "", e.error]
        .filter(Boolean)
        .join(" ");
}

/** Fixed vocabulary only, well below the support endpoint's 2000 character limit. */
export function supportReport(history: PacEventHistory) {
  const header = "ACO diagnostics (UTC)" + (history.incomplete ? " [partial]" : "");
  const lines: string[] = [];
  let remaining = 1900 - header.length;
  for (const event of history.events.toReversed()) {
    const line = row(event);
    if (line.length + 1 > remaining) break;
    lines.unshift(line);
    remaining -= line.length + 1;
  }
  return [header, ...lines].join("\n");
}

function requireUser(rc: PacRequestContext) {
  if (!rc.sessionId || rc.caller.kind !== "user" || rc.caller.botId || rc.caller.threadId)
    throw new PacHttpError(403, "session_required", "A user session is required.");
  return rc.sessionId;
}
const privateJson = (value: unknown) => json(value, 200, { "cache-control": "private, no-store" });
const endpoint = "https://www.pac.computer/api/feedback/mail";
const validEmail = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length <= 254 &&
  /^[^\s@\p{Cc}]+@[^\s@\p{Cc}]+\.[^\s@\p{Cc}]{2,}$/u.test(value);

export function eventAccess(events: Pick<SystemEvents, "recent">, send = fetch) {
  const tickets = new Map<string, { at: number; ticket: string; message: string }>();
  const routes: PacHttpRoute[] = [
    {
      method: "GET",
      path: SYSTEM.events,
      auth: "session",
      handle: async (_, rc) => {
        requireUser(rc);
        return privateJson(events.recent());
      },
    },
    {
      method: "GET",
      path: "/pac/cli/events",
      auth: false,
      handle: async (request) => {
        if (!localCliAuthorized(request))
          throw new PacHttpError(401, "unauthorized", "Invalid local CLI credential.");
        const history = events.recent();
        return privateJson({ ...history, report: supportReport(history) });
      },
    },
    {
      method: "POST",
      path: SYSTEM.feedbackPreview,
      auth: "terminal",
      handle: async (_, rc) => {
        const session = requireUser(rc);
        const preview: PacFeedbackPreview = {
          message: supportReport(events.recent()),
          ticket: NodeCrypto.randomUUID(),
        };
        tickets.delete(session);
        if (tickets.size >= 64) tickets.delete(tickets.keys().next().value!);
        tickets.set(session, { ...preview, at: Date.now() });
        return privateJson(preview);
      },
    },
    {
      method: "POST",
      path: SYSTEM.feedbackSend,
      auth: "terminal",
      handle: async (request, rc) => {
        const session = requireUser(rc);
        const input = await readBoundedJson(request, 1024);
        if (
          !isRecord(input) ||
          input.confirmed !== true ||
          !validEmail(input.email) ||
          Object.keys(input).some((k) => !["confirmed", "ticket", "email"].includes(k))
        )
          throw new PacHttpError(
            400,
            "invalid_argument",
            "Confirm the preview and enter a reply email.",
          );
        const saved = tickets.get(session);
        const age = saved ? Date.now() - saved.at : -1;
        if (!saved || saved.ticket !== input.ticket || age < 0 || age >= 5 * 60_000)
          throw new PacHttpError(
            409,
            "preview_required",
            "Preview this report again before sending.",
          );
        tickets.delete(session);
        try {
          const result = await send(endpoint, {
            method: "POST",
            redirect: "error",
            credentials: "omit",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ email: input.email, message: saved.message }),
            signal: AbortSignal.timeout(15000),
          });
          const response: unknown = result.ok ? await result.json() : undefined;
          if (!isRecord(response) || response.ok !== true) throw new Error("not acknowledged");
        } catch {
          throw new PacHttpError(
            502,
            "feedback_unconfirmed",
            "Could not confirm delivery. Preview again before retrying.",
          );
        }
        return privateJson({ ok: true });
      },
    },
  ];
  const tools: PacTool[] = [
    {
      name: "pac_system_events",
      description:
        "With permission, read recent ACO update, service, connection and resource events in UTC. Returns a sanitized local report. Never submits feedback.",
      readOnly: true,
      approval: "always",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      handler: async (args, caller) => {
        if (Object.keys(args).length)
          throw new PacHttpError(400, "invalid_argument", "No arguments expected.");
        if (
          (caller.kind === "bot" || caller.botId || caller.threadId?.startsWith("ombhome:")) &&
          (!caller.botId ||
            !caller.threadId ||
            !botCapabilitiesForThread(caller.threadId)?.tools.includes("pac_system_events"))
        )
          throw new PacHttpError(
            403,
            "out_of_scope",
            "System events are not enabled for this Bot.",
          );
        return { report: supportReport(events.recent()) };
      },
    },
  ];
  return {
    routes: process.env.PAC_COMMUNITY === "1"
      ? routes.filter(({ path }) => path !== SYSTEM.feedbackSend && path !== SYSTEM.feedbackPreview)
      : routes,
    tools,
    clear: () => tickets.clear(),
  };
}
