import { SYSTEM, type PacEventHistory, type PacSystemEvent } from "@t3tools/pac-contracts";
import { botCapabilitiesForThread } from "../bots/capabilities.ts";
import { localCliAuthorized } from "../cliToken.ts";
import { json, type PacHttpRoute, type PacRequestContext, type PacTool } from "../module.ts";
import { PacHttpError } from "../util.ts";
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

export function eventAccess(events: Pick<SystemEvents, "recent">) {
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
  return { routes, tools };
}
