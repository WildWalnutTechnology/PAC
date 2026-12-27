import { beginSubmission } from "../analytics";
import { BOTS, type Bot } from "@t3tools/pac-contracts";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";

import { toastManager } from "~/components/ui/toast";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { randomUUID } from "~/lib/utils";

import { isPacApiError } from "../api";
import { invalidatePacRead, prefetchPacRead } from "../cache/pacCache";
import { usePacCompact } from "../shell/pacPhone";
import { pacApiFor, selectPacComputer } from "../usePacApi";
import { botAppLacksNewBot, onBotAppNewBot, requestBotAppNewBot } from "./botFrame";
import { joinProjectTeam, type WorkspaceBotTarget } from "./WorkspaceBotDialog";

interface Pending {
  readonly finish: ReturnType<typeof beginSubmission>;
  readonly target: WorkspaceBotTarget;
  readonly notJoined: string;
  readonly folderMissing: string;
}

const pending = new Map<string, Pending>();
let stopListening: (() => void) | null = null;

/**
 * The app's New bot makes the Bot and opens its chat. A Bot made for a workspace then
 * works in that folder and joins its Space, like the PAC form did.
 */
async function adopt(homeId: string, { target }: Pending) {
  const api = pacApiFor(target.environmentId);
  if (!api) throw new Error("Not connected");
  invalidatePacRead(api, BOTS.list);
  // Listing Bots also gives a new one its PAC id. Older ACO versions show the
  // mapping only in /pac/omb/bots, once the app's event stream has reached it.
  const { bots } = await api.get<{ bots: Bot[] }>(BOTS.list);
  let botId = bots.find((item) => item.homeLook?.id === homeId)?.botId;
  for (let attempt = 0; !botId && attempt < 5; attempt++) {
    if (attempt) await new Promise((resolve) => setTimeout(resolve, 1000));
    const mapped = await api.get<{ bots: { botId: string; homeId?: string }[] }>("/pac/omb/bots");
    botId = mapped.bots.find((item) => item.homeId === homeId)?.botId;
  }
  if (!botId) throw new Error("Bot not found");
  await api.patch<Bot>(BOTS.one(botId), { defaultProjectPath: target.workspaceRoot });
  const joined = await joinProjectTeam(api, target, botId).catch(() => false);
  void prefetchPacRead(api, target.environmentId, BOTS.list, {}, { reuseMs: 0 });
  if (!joined) throw new Error("Not joined");
}

function listen() {
  stopListening ??= onBotAppNewBot((reply) => {
    const request = pending.get(reply.request);
    if (!request) return;
    pending.delete(reply.request);
    if (pending.size === 0) {
      stopListening?.();
      stopListening = null;
    }
    request.finish("created" in reply ? "success" : "legacy" in reply ? "cancelled" : "failure");
    if (!("created" in reply)) return;
    void adopt(reply.created, request).catch((error: unknown) => {
      const folder =
        isPacApiError(error) && error.status === 400 && /folder/iu.test(error.originalMessage);
      toastManager.add({
        type: "error",
        title: folder ? request.folderMissing : request.notJoined,
      });
    });
  });
}

/**
 * New bot from a workspace or its Space, made like the BOTS page's own New bot: the Bot app
 * creates it from its New bot defaults and opens its chat. Null where the BOTS page shows no
 * roster (phones, narrow windows); the caller then keeps PAC's form. The returned function
 * answers false when the computer's Bot app is too old to take the request.
 */
export function useBotAppNewBot(): ((target: WorkspaceBotTarget) => boolean) | null {
  const gt = useGT();
  const router = useRouter();
  const compact = usePacCompact();
  const narrow = useMediaQuery("(max-width: 767px)");
  if (compact || narrow) return null;
  return (target) => {
    if (botAppLacksNewBot(target.environmentId)) return false;
    const request = randomUUID();
    pending.set(request, {
      finish: beginSubmission(
        import.meta.env.VITE_PAC_WEB === "1" ? null : target.environmentId,
        "bot_create",
      ),
      target,
      notJoined: gt`Bot created. Retry to add it to this project, or choose it from Add bot.`,
      folderMissing: gt`Workspace folder missing` + " · " + target.workspaceRoot,
    });
    listen();
    selectPacComputer(target.environmentId);
    requestBotAppNewBot(target.environmentId, request);
    void router.navigate({ to: "/pac/$", params: { _splat: "bots" } });
    return true;
  };
}
