
import { TouchLoading } from "../cache/PhoneLoading";
import {
  ASSISTANCE_FAVORITE_LIMIT,
  ASSISTANCE_NAME_LIMIT,
  isAssistanceDeviceCode,
  isAssistanceName,
  type PacAssistanceFavorite,
  type PacAssistanceFavorites,
  type PacAssistanceFavoritesRequest,
} from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { ArrowLeftIcon, PencilIcon, StarIcon, StarOffIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Input } from "~/components/ui/input";
import { PillButton } from "../settings/ui";

export type AssistanceFavoritesCall = (
  request: PacAssistanceFavoritesRequest,
) => Promise<PacAssistanceFavorites>;

function formatted(code: string) {
  return (
    <code dir="ltr" className="font-mono text-xs tabular-nums text-muted-foreground">
      {code.match(/.{4}/gu)?.join(" ")}
    </code>
  );
}

/** Selecting an address only fills the ID. Nothing here can start or authorize a session. */
export function AssistanceFavorites({
  call,
  code,
  back,
  select,
}: {
  readonly call: AssistanceFavoritesCall;
  readonly code: string | null;
  readonly back: () => void;
  readonly select: (code: string) => void;
}) {
  const gt = useGT();
  const [book, setBook] = useState<PacAssistanceFavorites | null>(null);
  const [editing, setEditing] = useState<(PacAssistanceFavorite & { adding: boolean }) | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- load the encrypted local list only while its account's favorites view is open
  useEffect(() => {
    let live = true;
    void call({ action: "list" }).then(
      (result) => {
        if (live) setBook(result);
      },
      () => {
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [call]);

  const update = async (request: PacAssistanceFavoritesRequest) => {
    if (busy) return;
    setBusy(true);
    try {
      setBook(await call(request));
      setEditing(null);
      setFailed(false);
    } catch {
      setFailed(true);
    }
    setBusy(false);
  };
  const initial = code && !book?.items.some((item) => item.code === code) ? code : "";
  const name = editing?.name.trim() ?? "";
  const id = editing?.code.replaceAll(/[ -]/gu, "").toUpperCase() ?? "";
  const duplicate = editing?.adding && book?.items.some((item) => item.code === id);
  const canSave = !busy && !duplicate && isAssistanceName(name) && isAssistanceDeviceCode(id);
  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <PillButton tone="ghost" onClick={back} disabled={busy}>
          <ArrowLeftIcon /> {gt`Back`}
        </PillButton>
        <h3 className="font-semibold">{gt`Favorites`}</h3>
      </div>
      <p className="text-xs leading-5 text-muted-foreground">
        {gt`Only the device ID and name are saved on this computer. Each connection still needs approval.`}
      </p>
      {failed ? (
        <div className="flex items-center gap-2">
          <p
            role="alert"
            className="text-destructive"
          >{gt`Could not access the saved assistance settings. Try again.`}</p>
          <PillButton
            disabled={busy}
            onClick={() => void update({ action: "list" })}
          >{gt`Retry`}</PillButton>
        </div>
      ) : !book ? (
        <p role="status">
          <TouchLoading page />
        </p>
      ) : editing ? (
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            event.stopPropagation();
            if (canSave) void update({ action: "save", code: id, name, revision: book.revision });
          }}
        >
          {editing.adding ? (
            <label className="grid gap-2">
              {gt`Device ID`}
              <Input
                value={editing.code}
                maxLength={24}
                autoComplete="off"
                spellCheck={false}
                placeholder="0000 0000 0000 0000"
                disabled={busy}
                onChange={(event) =>
                  setEditing({ ...editing, code: event.currentTarget.value.toUpperCase() })
                }
              />
            </label>
          ) : (
            <div>{formatted(editing.code)}</div>
          )}
          {duplicate && <p role="status">{gt`This device is already in Favorites.`}</p>}
          <label className="grid gap-2">
            {gt`Name`}
            <Input
              value={editing.name}
              maxLength={ASSISTANCE_NAME_LIMIT}
              autoComplete="off"
              disabled={busy}
              onChange={(event) => setEditing({ ...editing, name: event.target.value })}
            />
          </label>
          <div className="flex gap-2">
            <PillButton type="submit" tone="primary" disabled={!canSave}>{gt`Save`}</PillButton>
            <PillButton disabled={busy} onClick={() => setEditing(null)}>
              {(gt`Cancel`)}
            </PillButton>
          </div>
        </form>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            {initial && formatted(initial)}
            {book.items.length < ASSISTANCE_FAVORITE_LIMIT ? (
              <PillButton
                disabled={busy}
                onClick={() => setEditing({ code: initial, name: "", adding: true })}
              >
                <StarIcon /> {gt`Add to favorites`}
              </PillButton>
            ) : (
              <p role="status">{gt`You can save up to ${{ count: ASSISTANCE_FAVORITE_LIMIT }} devices.`}</p>
            )}
          </div>
          {!initial && !book.items.length && <p>{gt`No favorites yet`}</p>}
          <ul className="divide-y divide-border">
            {book.items.map((item) => (
              <li key={item.code} className="flex items-center gap-1 py-1">
                <button
                  type="button"
                  disabled={busy}
                  className="grid min-w-0 flex-1 gap-1 rounded-lg px-2 py-2 text-left hover:bg-foreground/6 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  onClick={() => select(item.code)}
                >
                  <bdi className="truncate font-medium">{item.name}</bdi>
                  {formatted(item.code)}
                </button>
                <PillButton
                  disabled={busy}
                  tone="ghost"
                  className="size-9 shrink-0 px-0 pointer-coarse:size-11"
                  title={gt`Rename`}
                  aria-label={gt`Rename`}
                  onClick={() => setEditing({ ...item, adding: false })}
                >
                  <PencilIcon />
                </PillButton>
                <PillButton
                  disabled={busy}
                  tone="ghost"
                  className="size-9 shrink-0 px-0 pointer-coarse:size-11"
                  title={gt`Remove from favorites`}
                  aria-label={gt`Remove from favorites`}
                  onClick={() => {
                    if (book.revision)
                      void update({ action: "remove", code: item.code, revision: book.revision });
                  }}
                >
                  <StarOffIcon />
                </PillButton>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
