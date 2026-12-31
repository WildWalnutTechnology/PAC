import * as Effect from "effect/Effect";
import { botIdFromComputerDesktopId } from "@t3tools/pac-contracts";
import { botCapabilitiesForThread } from "../bots/capabilities.ts";
import { PacHttpError } from "../util.ts";
import { pacPreviewDesktopId } from "./previewBrowser.ts";

/** PAC desktop tools that can be exposed directly in a Bot inbox. */
export const botDesktopTools: ReadonlySet<string> = new Set([
  "pac_computer_status",
  "pac_computer_use",
  "pac_computer_snapshot",
  "pac_computer_input",
  "pac_computer_window_list",
  "pac_computer_window_focus",
  "pac_computer_launch",
  "pac_computer_clipboard_read",
  "pac_computer_clipboard_write",
]);

const guiPrograms = ["browser", "chrome", "files", "terminal"];

/** The inbox can open desktop apps. Raw command execution belongs to project work. */
export function directDesktopDefinition<T extends { name: string }>(spec: T) {
  if (spec.name !== "pac_computer_launch") return spec;
  return {
    ...spec,
    description:
      "Open Chrome, the file manager or a terminal on your assigned VNC Agent 电脑. Use program 'browser' to open Chrome, optionally with one web URL in args. When pac_computer_snapshot is allowed, include snapshot:true for the first image. If loading, observe again without relaunching.",
    inputSchema: {
      type: "object",
      properties: {
        program: { type: "string", enum: guiPrograms },
        args: { type: "array", maxItems: 1, items: { type: "string" } },
        snapshot: { type: "boolean" },
      },
      required: ["program"],
      additionalProperties: false,
    },
  };
}

export function validGuiLaunch(args: Record<string, unknown>): boolean {
  const program = args.program;
  const argv = args.args === undefined ? [] : args.args;
  const browser = program === "browser" || program === "chrome";
  return (
    typeof program === "string" &&
    guiPrograms.includes(program) &&
    Object.keys(args).every((key) => key === "program" || key === "args" || key === "snapshot") &&
    (args.snapshot === undefined || typeof args.snapshot === "boolean") &&
    Array.isArray(argv) &&
    argv.length <= (browser ? 1 : 0) &&
    argv.every((arg) => typeof arg === "string")
  );
}

export function desktopGuidance(tools: ReadonlySet<string>): string | undefined {
  const ownDesktop = [...botDesktopTools].some((name) => tools.has(name));
  const linkedDevice = [...tools].some((name) => name.startsWith("pac_link_"));
  if (!ownDesktop && !linkedDevice) return undefined;
  const instructions: string[] = [];
  if (ownDesktop) {
    instructions.push(
      "Use this Bot's visible Agent 电脑 when the user asks to look something up on a live website, check a logged-in page, or operate a desktop app. Inspect the page before answering. Answer directly when the conversation already contains what you need.",
    );
    if (tools.has("pac_computer_launch"))
      instructions.push(
        "For a named URL, call pac_computer_launch with program 'browser' and args [url]." +
          (tools.has("pac_computer_snapshot")
            ? " Include snapshot:true for a first view. Use its pixels directly."
            : ""),
      );
    if (tools.has("pac_computer_use"))
      instructions.push(
        "Use pac_computer_use({}) when you need a fresh view. Batch predictable actions with pac_computer_use({actions:[...]}). Reuse its image. For a slow repaint add waitForChangeMs:600.",
      );
    else if (tools.has("pac_computer_snapshot"))
      instructions.push("Call pac_computer_snapshot to read the visible result.");
  }
  instructions.push(
    "An explicit @ computer takes priority. Use only that target. For the user's own Mac or Windows PC use pac_link_* with its exact alias. A Local Agent on its own PAC uses device '@local'. For deferred tools use pac_call. If access is missing, stop and explain what needs enabling.",
  );
  if (tools.has("pac_link_devices"))
    instructions.push(
      "Only when the alias is unknown, resolve it with pac_link_devices({probe:false}). Ask if ambiguous.",
    );
  if (tools.has("pac_link_screen_snapshot")) {
    instructions.push(
      "Start with pac_link_screen_snapshot on that device. Wait for the full image before input.",
    );
    if (tools.has("pac_link_screen_input"))
      instructions.push(
        "Batch predictable steps with pac_link_screen_input on the same device and display, snapshot:true. Verify with its image before the next batch. If screenshots require separate approval, omit snapshot and request a new image afterwards. On outcome_unknown, partial_input or snapshot_after_input_failed never repeat the batch.",
      );
  }
  if (tools.has("pac_link_screen_info") && tools.has("pac_link_screen_show")) {
    instructions.push(
      "On desktop_unavailable check pac_link_screen_info. For a locked or sleeping linked Mac, if the owner asks or previously authorized automatic unlock in this chat, call pac_link_screen_show with requestUnlock:true without asking again. The direct viewer handles first-time consent and approved automatic unlock. Never take login passwords in chat or tools. Use pac_link_screen_info with waitForUnlock:true once. Resume only after unlocked and a new full screenshot.",
    );
  }
  instructions.push(
    "On human_control stop input and wait for handback. On control_changed or snapshot_required take a fresh screenshot before any input. Never reuse stale coordinates.",
    "On user_active, screen_busy or missing permission, report it and wait. Do not retry or switch devices.",
  );
  return instructions.join(" ");
}

export const botDesktopModelContext = (threadId: string) =>
  Effect.tryPromise({
    try: async () => pacPreviewDesktopId(threadId),
    catch: (cause) =>
      cause instanceof PacHttpError
        ? cause
        : new PacHttpError(
            503,
            "desktop_lookup_failed",
            "Unable to identify the Bot desktop.",
            cause,
          ),
  }).pipe(
    Effect.map((id) => {
      if (!botIdFromComputerDesktopId(id)) return [];
      const selected = botCapabilitiesForThread(threadId)?.tools;
      const text = desktopGuidance(selected ? new Set(selected) : botDesktopTools);
      return text ? [{ key: "pac_bot_desktop", text }] : [];
    }),
    Effect.catch((cause) =>
      cause.code === "parent_bot_required"
        ? Effect.succeed([
            {
              key: "pac_bot_desktop",
              text: "Your parent Bot operates its visible PAC desktop. Return any requested GUI action to that Bot so it can perform the action and verify the visible result.",
            },
          ])
        : Effect.logWarning("Failed to identify the Bot desktop for model context.", {
            cause,
          }).pipe(Effect.as([])),
    ),
  );
