import { COMPUTER, type Bot, type ComputerSettings } from "@t3tools/pac-contracts";
import { T, useGT } from "gt-react";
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
import { Input } from "~/components/ui/input";
import { Spinner } from "~/components/ui/spinner";
import { Switch } from "~/components/ui/switch";

import type { PacApi } from "../api";
import { useBotList } from "../bots/useBotsData";
import { usePacApi, usePacResource } from "../usePacApi";
import { InlineError, PillButton, SettingsLine } from "./ui";

type SavedSettings = ComputerSettings & { restartNeeded?: boolean };

/** Agent 电脑浏览器: Chrome's home page, its downloads and which Bots share its logins (computer settings). */
export function BrowserConfigLine() {
  const gt = useGT();
  const settings = usePacResource<SavedSettings>(COMPUTER.settings);
  const api = usePacApi();
  const bots = useBotList();
  const [open, setOpen] = useState(false);
  const current = settings.data;
  return (
    <>
      <SettingsLine
        title={gt`Agent computer browser`}
        description={
          current
            ? gt`Home page ${{ page: current.homePage === "about:blank" ? gt`blank page` : current.homePage }} · downloads to ~/${{ folder: current.downloadDir }}`
            : gt`Home page, download folder and website logins.`
        }
        control={
          <PillButton disabled={!current} onClick={() => setOpen(true)}>
            <T>Configure</T>
          </PillButton>
        }
      />
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogPopup data-pac-task-dialog="" className="max-w-md">
          {open && current ? (
            <BrowserForm
              api={api}
              bots={bots.data?.bots ?? []}
              initial={current}
              onSaved={() => {
                settings.reload();
                setOpen(false);
              }}
            />
          ) : null}
        </DialogPopup>
      </Dialog>
    </>
  );
}

export function BrowserForm(props: {
  readonly api: PacApi | null;
  readonly bots: ReadonlyArray<Pick<Bot, "botId" | "name" | "egressIp">>;
  readonly initial: ComputerSettings;
  readonly onSaved: () => void;
}) {
  const gt = useGT();
  const { api, bots } = props;
  const [homePage, setHomePage] = useState(
    props.initial.homePage === "about:blank" ? "" : props.initial.homePage,
  );
  const [downloadDir, setDownloadDir] = useState(props.initial.downloadDir);
  // Absent on servers where Bots never share.
  const savedSeparate = props.initial.separateLoginBots;
  const [separate, setSeparate] = useState<ReadonlySet<string>>(() => new Set(savedSeparate));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [restartNeeded, setRestartNeeded] = useState(false);
  const save = async () => {
    if (api === null) return;
    setBusy(true);
    setError(null);
    try {
      const saved = await api.put<SavedSettings>(COMPUTER.settings, {
        homePage: homePage.trim() || "about:blank",
        downloadDir: downloadDir.trim(),
        ...(savedSeparate ? { separateLoginBots: [...separate] } : {}),
      });
      if (saved.restartNeeded) setRestartNeeded(true);
      else props.onSaved();
    } catch (cause) {
      setError(cause);
    }
    setBusy(false);
  };
  return (
    <form
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <DialogHeader>
        <DialogTitle>{gt`Agent computer browser`}</DialogTitle>
        <DialogDescription>
          {restartNeeded
            ? gt`Saved. Chrome on the Agent computer uses it after the next restart.`
            : gt`Applies to Chrome on the Agent computer of this computer.`}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <label className="flex flex-col gap-2">
          <span className="text-sm font-medium">{gt`Home page`}</span>
          <Input
            value={homePage}
            placeholder="https://"
            onChange={(event) => setHomePage(event.target.value)}
          />
          <span className="text-sm leading-5.5 text-muted-foreground">
            <T>Leave empty for a blank page.</T>
          </span>
        </label>
        <label className="flex flex-col gap-2">
          <span className="text-sm font-medium">{gt`Download folder`}</span>
          <Input value={downloadDir} onChange={(event) => setDownloadDir(event.target.value)} />
          <span className="text-sm leading-5.5 text-muted-foreground">
            <T>A folder inside your home folder, e.g. Downloads.</T>
          </span>
        </label>
        {savedSeparate && bots.length > 0 ? (
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 text-sm font-medium">{gt`Website logins`}</legend>
            <span className="text-sm leading-5.5 text-muted-foreground">
              <T>
                All Agent computers share one set of website logins. Turn a Bot off to give it its
                own, for example when it talks to people outside. Its Chrome restarts.
              </T>
            </span>
            <ul className="flex flex-col">
              {bots.map((bot) => (
                <li key={bot.botId} className="flex min-h-11 items-center justify-between gap-3">
                  <span className="min-w-0">
                    <span className="block truncate text-sm">{bot.name}</span>
                    {bot.egressIp ? (
                      <span className="block text-xs text-muted-foreground">
                        <T>Has its own egress IP, so it keeps its own logins.</T>
                      </span>
                    ) : null}
                  </span>
                  <Switch
                    aria-label={gt`Share website logins with ${{ bot: bot.name }}`}
                    disabled={Boolean(bot.egressIp)}
                    checked={!bot.egressIp && !separate.has(bot.botId)}
                    onCheckedChange={(checked) => {
                      const next = new Set(separate);
                      if (checked) next.delete(bot.botId);
                      else next.add(bot.botId);
                      setSeparate(next);
                    }}
                  />
                </li>
              ))}
            </ul>
          </fieldset>
        ) : null}
        <InlineError error={error} />
      </DialogPanel>
      <DialogFooter>
        {restartNeeded ? (
          <Button type="button" onClick={props.onSaved}>
            <T>Done</T>
          </Button>
        ) : (
          <Button type="submit" disabled={busy || api === null}>
            {busy ? <Spinner size="sm" /> : null}
            <T>Save</T>
          </Button>
        )}
      </DialogFooter>
    </form>
  );
}
