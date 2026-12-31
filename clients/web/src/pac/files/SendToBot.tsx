import { trackSubmission } from "../submissionAnalytics";
/**
 * 发给 Bot…: the chosen files go to a Bot's main conversation in the computer's Bot app, as a
 * message with their paths; the Bot reads them from this computer. Folders are left out.
 */
import type { FileEntry } from "@t3tools/pac-contracts";
import { T, useGT } from "gt-react";

import { BotAvatar } from "@pac/mascot";
import { useBotProfiles } from "../bots/useHomeLooks";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Textarea } from "~/components/ui/textarea";
import { cn } from "~/lib/utils";

import { isPacApiError } from "../api";
import { usePacApi, usePacResource } from "../usePacApi";

interface HomeBot {
  readonly botId: string;
  readonly name: string;
}

export function SendToBotDialog(props: {
  readonly entries: ReadonlyArray<FileEntry>;
  readonly onClose: () => void;
  readonly onSent: (bot: HomeBot) => void;
}) {
  const gt = useGT();
  const api = usePacApi();
  const profiles = useBotProfiles(api);
  const bots = usePacResource<{ bots: HomeBot[] }>("/pac/omb/bots", { persist: false });
  const [botId, setBotId] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const files = props.entries.filter((entry) => entry.type !== "dir");
  const list = bots.data?.bots ?? [];

  const chosen = list.find((bot) => bot.botId === botId) ?? null;
  const send = async () => {
    if (!api || !chosen || files.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      await trackSubmission(api, "file_send_to_bot", () =>
        api.post("/pac/omb/send", {
          botId: chosen.botId,
          body: note.trim(),
          attachments: files.map((entry) => ({ path: entry.path })),
        }),
      );
      props.onSent(chosen);
    } catch (failure) {
      setError(isPacApiError(failure) ? failure.message : String(failure));
    }
    setBusy(false);
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup data-pac-task-dialog="" className="sm:max-w-[26rem]">
        <DialogHeader>
          <DialogTitle>
            {files.length === 1
              ? gt`Send “${{ name: files[0]!.name }}” to a bot`
              : gt`Send ${{ count: files.length }} files to a bot`}
          </DialogTitle>
          <DialogDescription>
            {gt`The bot gets the file paths in its conversation and reads them on this computer.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {(bots.data !== undefined && list.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {gt`No bots yet. Make one on the Bots page first.`}
            </p>
          ) : (
            <ul className="flex max-h-64 flex-col gap-0.5 overflow-y-auto" role="radiogroup">
              {list.map((bot) => (
                <li key={bot.botId}>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={bot.botId === botId}
                    onClick={() => setBotId(bot.botId)}
                    className={cn(
                      "flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left",
                      (bot.botId === botId
                          ? "bg-accent"
                          : "hover:bg-accent/60"),
                    )}
                  >
                    <span aria-hidden className="flex shrink-0">
                      <BotAvatar
                        bot={profiles.get(bot.botId) ?? bot}
                        size={18}
                        motion={false}
                        interactive={false}
                      />
                    </span>
                    <span className="min-w-0 flex-1 truncate text-sm font-medium">{bot.name}</span>

                  </button>
                </li>
              ))}
            </ul>
          ))}
          <Textarea
            rows={2}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder={gt`What should it do with them? (optional)`}
            aria-label={gt`Message`}
          />
          {error ? <p className="text-sm text-destructive-foreground">{error}</p> : null}
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={props.onClose}>
            <T>Cancel</T>
          </Button>
          {((
            <Button disabled={busy || !chosen || files.length === 0} onClick={() => void send()}>
              {gt({ context: "button, sends files to a bot" })`Send`}
            </Button>
          ))}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
