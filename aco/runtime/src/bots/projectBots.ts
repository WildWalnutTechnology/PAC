import { BOTS, type Bot } from "@t3tools/pac-contracts";
import { homeAvatarOf, homeAvatarProfile, spiritOf } from "@t3tools/pac-contracts/botAppearance";
import { json, pacError, type PacHttpRoute } from "../module.ts";
import { MausHttpError, request, object, type MausEndpoint } from "./openMausHost.ts";
import type { BotStore } from "./store.ts";

// The embedded picker edits the home bot directly. Reflect entering and leaving
// the shared spirit set while retaining the user's choices for other themes.
// A Bot without a built-in choice (none yet, or a retired format) takes its home
// mascot, so no device theme or id hash decides how it looks.
function currentAvatar(raw: Record<string, unknown>, saved?: string) {
  const live = homeAvatarOf(raw);
  const specs = saved?.split("|").filter(Boolean) ?? [];
  if (!specs.some((spec) => homeAvatarProfile(spec))) {
    if (!live) return saved;
    return [live, ...specs.filter((spec) => spec.startsWith("theme:"))].join("|");
  }
  if (typeof raw.mascotBody !== "string") return saved;
  if (!spiritOf(live) && !specs.some((spec) => spiritOf(spec))) return saved;
  const rest = specs.filter(
    (spec) => !spiritOf(spec) && !spec.startsWith(live.split(":")[0] + ":"),
  );
  return [live, ...rest].filter(Boolean).join("|");
}

// Space uses PAC ids, including after an OpenMausBot migration. Never accept an
// instance id from the client or forward arbitrary settings to the home instance.
export function projectBotRoutes(
  store: () => BotStore,
  endpoint: () => Promise<MausEndpoint> | undefined,
  identity: (id: string, name: string) => Bot,
  homeIdForBot: (botId: string) => string | undefined,
): PacHttpRoute[] {
  const route = (method: PacHttpRoute["method"], suffix = ""): PacHttpRoute => ({
    path: BOTS.list + suffix,
    method,
    auth: "session",
    async handle(req, rc) {
      if (rc.caller.kind !== "user" || rc.caller.botId || rc.caller.threadId)
        return pacError(403, "forbidden", "User session required");
      const invalid = () => pacError(400, "invalid", "Invalid bot settings");
      const missing = () => pacError(404, "not_found", "Bot not found");
      const input = object(await req.json().catch(() => null));
      const db = store();
      const id = rc.params.id;
      const creating = !id && method === "POST";
      const name = typeof input.name === "string" ? input.name.trim() : "";
      if ((creating || input.name !== undefined) && (!name || name.length > 80)) return invalid();
      const avatar = input.avatar;
      if (avatar !== undefined && (typeof avatar !== "string" || avatar.length > 4096))
        return invalid();
      const workspace = input.defaultProjectPath;
      if (workspace !== undefined && typeof workspace !== "string") return invalid();
      try {
        const ep = await endpoint();
        if (!ep) return pacError(503, "unavailable", "OpenMausBot unavailable");
        const projectBot = (raw: Record<string, unknown>) => {
          if (typeof raw.id !== "string" || !raw.id || typeof raw.name !== "string" || !raw.name)
            return;
          const record = identity(raw.id, raw.name);
          const look = currentAvatar(raw, record.avatar);
          // Store the filled look, so runs and the embedded app read the same one.
          if (look && !record.avatar?.split("|").some((spec) => homeAvatarProfile(spec)))
            db.fillAvatar(record.botId, look);
          const selection = object(raw.modelSelection);
          const model = selection.model;
          const instance = selection.instanceId;
          const effort = selection.effort;
          return {
            ...record,
            ...(look !== undefined && { avatar: look }),
            homeLook: {
              id: raw.id,
              ...(typeof raw.color === "string" && { color: raw.color }),
              ...(typeof raw.mascotBody === "string" && { mascotBody: raw.mascotBody }),
              ...(typeof raw.mascotMaterial === "string" && { mascotMaterial: raw.mascotMaterial }),
              ...(typeof raw.mascotBodyColor === "string" && {
                mascotBodyColor: raw.mascotBodyColor,
              }),
            },
            name: raw.name,
            paused: raw.paused === true,
            ...(typeof model === "string" && { model }),
            ...(typeof instance === "string" && { harness: instance }),
            ...(typeof effort === "string" && { effort }),
            ...(raw.busy === true && { activity: { status: "running" as const } }),
          };
        };
        if (method === "GET") {
          const snapshot = await request(ep, "bots?messages=0");
          if (!Array.isArray(snapshot.bots))
            return pacError(502, "unavailable", "Bot list unavailable");
          const bots = [];
          for (const row of snapshot.bots) {
            const raw = object(row);
            if (raw.hidden === true || raw.archived === true) continue;
            const bot = projectBot(raw);
            if (!bot) continue;
            if (id === bot.botId)
              return json({ ...bot, instructions: typeof raw.soul === "string" ? raw.soul : "" });
            bots.push(bot);
          }
          return id ? missing() : json({ bots });
        }
        const known = id ? homeIdForBot(id) : undefined;
        if (!creating && !known) return missing();
        const path = "bots/" + encodeURIComponent(known ?? "");
        if (method === "DELETE" && id) {
          await request(ep, path, undefined, { method });
          db.deleteBot(id);
          return json({ ok: true });
        }
        if (suffix.endsWith("/persona")) {
          if (typeof input.instructions !== "string") return invalid();
          await request(ep, path + "/profile", { soul: input.instructions }, { method: "PATCH" });
          return json({ ok: true });
        }
        const model = typeof input.model === "string" ? input.model.trim() : "";
        const provider =
          typeof input.harness === "string" && input.harness.trim()
            ? input.harness.trim()
            : "codex";
        const selection = model
          ? {
              modelSelection: {
                instanceId: provider === "claudeAgent" ? "claude" : provider,
                model,
                ...(typeof input.effort === "string" && input.effort && { effort: input.effort }),
              },
            }
          : {};
        const folder = typeof workspace === "string" ? { cwd: workspace || null } : {};
        const appearance = homeAvatarProfile(avatar);
        let record;
        if (creating) {
          const response = await request(ep, "bots", {
            name,
            ...selection,
            settings: {
              ...folder,
              ...appearance,
              ...(typeof input.instructions === "string" && { soul: input.instructions }),
            },
            ...(typeof input.role === "string" && { title: input.role }),
          });
          record = projectBot(object(response.bot));
        } else if (id) {
          if (name) await request(ep, path + "/profile", { name }, { method: "PATCH" });
          if (homeIdForBot(id) !== known) return missing();
          if (model || workspace !== undefined || appearance)
            await request(
              ep,
              path,
              { ...selection, ...folder, ...appearance },
              { method: "PATCH" },
            );
          record = db.getBot(id);
        }
        if (!record) return missing();
        db.updateProjectProfile(record.botId, name || record.name, avatar, workspace);
        return json({ ...record, ...db.getBot(record.botId), ...(model && { model }) });
      } catch (error) {
        return error instanceof MausHttpError
          ? pacError(error.status, "bot_request", error.message)
          : pacError(502, "unavailable", "OpenMausBot unavailable");
      }
    },
  });
  return [
    route("GET"),
    route("POST"),
    route("GET", "/:id"),
    route("PATCH", "/:id"),
    route("DELETE", "/:id"),
    route("POST", "/:id/persona"),
  ];
}
