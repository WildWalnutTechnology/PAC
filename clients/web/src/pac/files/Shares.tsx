import { trackSubmission } from "../submissionAnalytics";
/**
 * 共享… and 我共享的: time-limited download links for single files, served by the computer and
 * opened from outside through its public entry. One user per computer, so nothing is shared with
 * an account; whoever has the link can download until it expires or is revoked.
 */
import {
  FILE_ROUTES,
  type FileEntry,
  type FileShare,
  type FileSharesResponse,
} from "@t3tools/pac-contracts";
import { part, plural, T, useGT } from "gt-react";
import { EllipsisIcon, LinkIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { PacMorphIcon } from "~/pac/PacMorphIcon";

import { Button } from "~/components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { toastManager } from "~/components/ui/toast";
import { cn } from "~/lib/utils";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";

import { isPacApiError, type PacApi } from "../api";
import { webComputerOrigin } from "../web/browserSession";
import { usePacApi, usePacResource } from "../usePacApi";
import {
  fileShareUrl,
  formatSize,
  SHARE_DURATIONS,
  shareTimeLeft,
  webShareOrigin,
} from "./files.logic";
import { KindIcon } from "./parts";
import { PhoneFileArt } from "./PhoneFileArt";
import { usePacCompact } from "../shell/pacPhone";

export function useShares() {
  return usePacResource<FileSharesResponse>(FILE_ROUTES.shares, { persist: false });
}

const directShareOrigin = (api: PacApi | null) =>
  webShareOrigin(api?.connection, window.location.origin, webComputerOrigin());

const copyLink = (url: string, done: string) =>
  void navigator.clipboard.writeText(url).then(
    () => toastManager.add({ type: "success", title: done }),
    () => undefined,
  );

function useTimeLeft() {
  const gt = useGT();
  return (share: FileShare, now: number) => {
    if (share.status === "revoked") return gt({ context: "share link" })`Revoked`;
    if (share.status === "expired") return gt({ context: "share link" })`Expired`;
    const left = shareTimeLeft(share.expiresAt, now);
    return left.unit === "days"
      ? gt`${plural({ count: left.count }, { "=1": "1 day left", other: part`${{ count: left.count }} days left` })}`
      : left.unit === "hours"
        ? gt`${plural({ count: left.count }, { "=1": "1 hour left", other: part`${{ count: left.count }} hours left` })}`
        : gt`Less than an hour left`;
  };
}

/** 共享…: pick how long the link works, then copy it. */
export function ShareDialog(props: { readonly entry: FileEntry; readonly onClose: () => void }) {
  const gt = useGT();
  const phone = usePacCompact();
  const api = usePacApi();
  const status = useShares();
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onCopy: () => toastManager.add({ type: "success", title: gt`Link copied` }),
  });
  const [hours, setHours] = useState(72);
  const [busy, setBusy] = useState(false);
  const [share, setShare] = useState<FileShare | null>(null);
  const [error, setError] = useState<string | null>(null);
  const origin = directShareOrigin(api);
  const url = share && fileShareUrl(share, origin);
  const ingress = !origin && status.data?.ingress;
  const tooLarge =
    !origin && status.data !== undefined && props.entry.size > status.data.publicMaxBytes;
  const labels: Record<number, string> = {
    1: gt`1 hour`,
    24: gt`1 day`,
    72: gt`3 days`,
    168: gt`7 days`,
  };
  const create = () => {
    if (!api) return;
    setBusy(true);
    setError(null);
    void trackSubmission(api, "file_share_create", () =>
      api.post<FileShare>(FILE_ROUTES.shares, { path: props.entry.path, expiresInHours: hours }),
    )
      .then(setShare, (failure: unknown) =>
        setError(isPacApiError(failure) ? failure.message : String(failure)),
      )
      .finally(() => setBusy(false));
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup data-pac-task-dialog="" className="sm:max-w-[28rem]">
        <DialogHeader>
          {phone && (
            <button
              type="button"
              data-pac-phone-circle=""
              aria-label={gt`Cancel`}
              onClick={props.onClose}
            >
              <XIcon size={22} />
            </button>
          )}
          <DialogTitle>
            {phone ? gt`Share file` : gt`Share “${{ name: props.entry.name }}”`}
          </DialogTitle>
          <DialogDescription className={phone ? "sr-only" : undefined}>
            {gt`Makes a download link that works for a while. Anyone with the link can download this file; you can revoke it under Shared by me.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {phone && (
            <div data-pac-files-summary="">
              <PhoneFileArt entry={props.entry} />
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-base font-medium">{props.entry.name}</span>
                <span className="text-sm text-muted-foreground">
                  {formatSize(props.entry.size)}
                </span>
              </span>
            </div>
          )}
          {phone && !share && (
            <p className="mb-2 text-sm text-muted-foreground">{gt`Link works for`}</p>
          )}
          {share ? (
            url ? (
              <div className="flex items-center gap-2 rounded-lg border border-border px-3 py-2">
                <LinkIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className="min-w-0 flex-1 truncate font-mono text-xs">{url}</span>
                <Button
                  variant="ghost-muted"
                  size="icon-xs"
                  aria-label={isCopied ? gt`Copied` : gt`Copy link`}
                  onClick={() => copyToClipboard(url)}
                >
                  <PacMorphIcon name={isCopied ? "check" : "copy"} size={14} />
                </Button>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">
                {gt`This computer has no public entry, so the link only opens where the computer can be reached.`}
              </p>
            )
          ) : (
            <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={gt`Link works for`}>
              {SHARE_DURATIONS.map((value) => (
                <Button
                  key={value}
                  type="button"
                  size="sm-pill"
                  role="radio"
                  aria-checked={hours === value}
                  variant={hours === value ? "default" : "outline"}
                  onClick={() => setHours(value)}
                >
                  {labels[value]}
                </Button>
              ))}
            </div>
          )}
          {phone && (
            <p className="mt-4 text-sm text-muted-foreground">{gt`Makes a download link that works for a while. Anyone with the link can download this file; you can revoke it under Shared by me.`}</p>
          )}
          {ingress && ingress.configured && !ingress.connected ? (
            <p className="text-xs text-warning-foreground">
              {gt`The public entry is not connected right now. The link opens once it is back.`}
            </p>
          ) : null}
          {tooLarge ? (
            <p className="text-xs text-warning-foreground">
              {gt`This file is larger than the public entry passes (${{ size: formatSize(status.data!.publicMaxBytes) }}); the link will refuse it.`}
            </p>
          ) : null}
          {error ? <p className="text-sm text-destructive-foreground">{error}</p> : null}
        </DialogPanel>
        <DialogFooter>
          {share ? (
            <Button onClick={props.onClose}>
              <T>Done</T>
            </Button>
          ) : (
            <Button disabled={busy || !api} onClick={create}>
              {phone && <LinkIcon size={18} />}
              {gt`Create link`}
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

/** 我共享的: every link with its time left and downloads; 撤销 stops one at once. */
export function SharesView(props: {
  readonly now: number;
  readonly onReveal: (path: string) => void;
  readonly onBrowse: () => void;
}) {
  const gt = useGT();
  const api = usePacApi();
  const shares = useShares();
  const timeLeft = useTimeLeft();
  const phone = usePacCompact();
  const [activeLinks, setActiveLinks] = useState(true);
  const list = shares.data?.shares ?? [];
  const origin = directShareOrigin(api);
  const revoke = (share: FileShare) => {
    if (!api) return;
    void trackSubmission(api, "file_share_revoke", () =>
      api.delete(FILE_ROUTES.share(share.shareId)),
    ).then(shares.reload, (error: unknown) =>
      toastManager.add({
        type: "error",
        title: gt`Could not revoke the link`,
        description: isPacApiError(error) ? error.message : String(error),
      }),
    );
  };
  if (shares.error) {
    return (
      <p className="px-6 py-16 text-center text-sm text-muted-foreground">{shares.error.message}</p>
    );
  }
  if (shares.data === undefined) return null;
  if (phone) {
    // ACO exposes outbound links only. Keep expired/revoked links accessible separately.
    const links = list.filter((share) => (share.status === "active") === activeLinks);
    return (
      <section className="flex min-h-0 flex-1 flex-col px-5">
        {list.length > 0 && (
          <div data-pac-files-segments="" role="group" aria-label={gt`Shared by me`}>
            <button
              type="button"
              aria-pressed={activeLinks}
              onClick={() => setActiveLinks(true)}
            >{gt`Active links`}</button>
            <button
              type="button"
              aria-pressed={!activeLinks}
              onClick={() => setActiveLinks(false)}
            >{gt`Inactive links`}</button>
          </div>
        )}
        {!origin && shares.data.ingress.configured && !shares.data.ingress.connected && (
          <p className="pt-3 text-sm text-warning-foreground">
            {gt`The public entry is not connected right now; links open again once it is back.`}
          </p>
        )}
        {links.length === 0 ? (
          <div data-pac-files-share-empty="">
            <LinkIcon size={60} strokeWidth={1.8} />
            <h2>{activeLinks ? gt`No shared files` : gt`No inactive links`}</h2>
            <p>
              {activeLinks
                ? gt`Touch and hold a file and choose Share to create a link.`
                : gt`Expired and revoked links appear here.`}
            </p>
            <button type="button" onClick={props.onBrowse}>{gt`Browse files`}</button>
          </div>
        ) : (
          <div className="mt-4 min-h-0 flex-1 overflow-y-auto">
            {links.map((share) => {
              const url = fileShareUrl(share, origin);
              return (
                <div key={share.shareId} data-pac-files-share-row="">
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-4 text-left"
                    onClick={() => props.onReveal(share.path)}
                  >
                    <PhoneFileArt entry={{ type: "file", name: share.name }} />
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate">{share.name}</span>
                      <span className="truncate text-sm text-muted-foreground">
                        {[
                          timeLeft(share, props.now),
                          formatSize(share.size),
                          gt`Downloads` + " " + share.downloads,
                        ].join(" · ")}
                      </span>
                    </span>
                  </button>
                  {activeLinks && (
                    <Menu>
                      <MenuTrigger
                        render={
                          <button
                            type="button"
                            aria-label={gt`More actions`}
                            className="grid size-11 place-items-center"
                          />
                        }
                      >
                        <EllipsisIcon size={22} />
                      </MenuTrigger>
                      <MenuPopup align="end" data-pac-files-menu="">
                        {url && (
                          <MenuItem
                            onClick={() => copyLink(url, gt`Link copied`)}
                          >{gt`Copy link`}</MenuItem>
                        )}
                        <MenuItem variant="destructive" onClick={() => revoke(share)}>{gt({
                          context: "stops a share link",
                        })`Revoke`}</MenuItem>
                      </MenuPopup>
                    </Menu>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    );
  }
  if (list.length === 0) {
    return (
      <p className="px-6 py-16 text-center text-sm text-muted-foreground">
        {gt`No links yet. Right-click a file and choose Share… to make one.`}
      </p>
    );
  }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-6">
      {!origin && shares.data.ingress.configured && !shares.data.ingress.connected ? (
        <p className="px-3 py-2 text-xs text-warning-foreground">
          {gt`The public entry is not connected right now; links open again once it is back.`}
        </p>
      ) : null}
      <table className="w-full text-sm">
        <thead>
          <tr className="h-9 text-left text-xs text-muted-foreground">
            <th className="px-3 font-normal">
              <T>Name</T>
            </th>
            <th className="w-36 px-3 font-normal">{gt({ context: "share link" })`Works for`}</th>
            <th className="w-24 px-3 text-right font-normal">{gt`Downloads`}</th>
            <th className="w-44 px-3" aria-label={gt`Actions`} />
          </tr>
        </thead>
        <tbody>
          {list.map((share) => {
            const active = share.status === "active";
            const url = fileShareUrl(share, origin);
            return (
              <tr key={share.shareId} className="h-11 border-t border-border/60">
                <td className="max-w-0 px-3">
                  <button
                    type="button"
                    className="flex w-full min-w-0 items-center gap-2.5 text-left"
                    onClick={() => props.onReveal(share.path)}
                  >
                    <KindIcon entry={{ name: share.name, type: "file" }} size={15} />
                    <span className={cn("truncate", !active && "text-muted-foreground")}>
                      {share.name}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {formatSize(share.size)}
                    </span>
                  </button>
                </td>
                <td
                  className={cn(
                    "px-3 text-xs",
                    "text-muted-foreground",
                    !active && "not-dark:text-muted-foreground/70",
                  )}
                >
                  {timeLeft(share, props.now)}
                </td>
                <td className="px-3 text-right text-xs text-muted-foreground tabular-nums">
                  {share.downloads}
                </td>
                <td className="px-3">
                  {active ? (
                    <div className="flex justify-end gap-1.5">
                      {url ? (
                        <Button
                          size="xs"
                          variant="outline"
                          onClick={() => copyLink(url, gt`Link copied`)}
                        >
                          {gt`Copy link`}
                        </Button>
                      ) : null}
                      <Button size="xs" variant="destructive-outline" onClick={() => revoke(share)}>
                        {gt({ context: "stops a share link" })`Revoke`}
                      </Button>
                    </div>
                  ) : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
