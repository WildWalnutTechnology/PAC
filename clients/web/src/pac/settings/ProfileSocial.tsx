

import { useGT, useLocale } from "gt-react";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useEffect, useState } from "react";
import type { PacProfile, PacProfileInput } from "@t3tools/pac-bridge";
import { ProfileActivity } from "./ProfileActivity";
import { requestConnect } from "../connection/computerActions";
import { pacComputerListStatus } from "../account/chooseComputer.logic";
import { usePacSnapshot } from "../account/pacAccountStore";
import {
  ChevronRightIcon,
  Pencil,
  LockKeyhole,
  Share2,
  MonitorIcon,
  UsersIcon,
} from "lucide-react";
import { AccountAvatar } from "../account/AccountAvatar";
import { PAC_WEBSITE_URL } from "../account/PacFirstRun";
import { pacBridge } from "../account/pacAccountStore";
import { InlineError, PillButton, SettingsBlock, SettingsLine } from "./ui";
import { Input } from "~/components/ui/input";
import { ensureLocalApi } from "~/localApi";

export function ProfileSocial({
  user,
  onOpen,
}: {
  user: { name: string | null; email: string; avatar: string | null };
  readonly onOpen?: (() => void) | undefined;
}) {
  const gt = useGT();
  const locale = useLocale();
  const { iphone, chinese } = { iphone: false, chinese: false };
  const now = Date.parse(useNowMinute() + "Z");
  const snapshot = usePacSnapshot();
  const [profile, setProfile] = useState<PacProfile | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [readFailure, setReadFailure] = useState<"unsupported" | "unavailable" | null>(null);

  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [friends, setFriends] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [copied, setCopied] = useState(false);
  const needsProfile = profile === null && readFailure === null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read the desktop profile on mount or retry, ignoring late responses after unmount.
  useEffect(() => {
    if (!needsProfile) return;
    let current = true;
    void pacBridge()
      ?.profile({ action: "read" })
      .then(
        (data) => {
          if (current) setProfile(data);
        },
        (cause) => {
          if (!current) return;
          const message = cause instanceof Error ? cause.message : String(cause);
          setReadFailure(message.includes("接口不存在") ? "unsupported" : "unavailable");
        },
      );
    return () => {
      current = false;
    };
  }, [needsProfile]);
  async function save(input: PacProfileInput) {
    const bridge = pacBridge();
    if (!bridge || busy) return;
    setBusy(true);
    setError(null);
    try {
      setProfile(await bridge.profile(input));
      if (input.action === "request") setEmail("");
      if (input.action === "name") setEditing(false);
    } catch (cause) {
      setError(cause);
    }
    setBusy(false);
  }
  const url = profile ? PAC_WEBSITE_URL + "/profiles/" + encodeURIComponent(profile.id) : "";
  const displayName = profile?.name ?? user.name ?? user.email;
  const pending = profile?.contacts.filter((c) => c.state === "received").length ?? 0;
  if (onOpen) {
    return (
      <button
        type="button"
        onClick={onOpen}
        className="-mx-2 flex min-w-0 items-center gap-3 rounded-lg px-2 py-2 text-left text-sm hover:bg-foreground/5 focus-visible:outline-2 focus-visible:outline-pac-focus"
      >
        <AccountAvatar account={{ ...user, name: displayName }} className="size-11 text-lg" />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate font-semibold">{displayName}</span>
          {displayName !== user.email && (
            <span className="truncate text-pac-sm text-muted-foreground">{user.email}</span>
          )}
        </span>
        <span className="font-medium @max-[22rem]:sr-only">{gt`Open profile`}</span>
        {pending > 0 && <span className="text-pac-chart-blue">{pending}</span>}
        <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      </button>
    );
  }
  return (
    <>
      <section data-pac-profile-header="">
        <AccountAvatar account={{ ...user, name: displayName }} className="size-20 text-2xl" />
        <h2 className="mt-1 max-w-full wrap-anywhere text-xl font-semibold">{displayName}</h2>
        {displayName !== user.email && (
          <p className="break-all text-sm text-muted-foreground">{user.email}</p>
        )}
        {(profile) && (
          <div data-pac-profile-actions="">
            <PillButton
              tone="ghost"
              aria-expanded={editing}
              onClick={() => {
                setName(displayName);
                setEditing(!editing);
              }}
            >
              <Pencil />
              {gt`Edit`}
            </PillButton>
            <PillButton
              tone="ghost"
              onClick={() => {
                setName(displayName);
                setEditing(true);
              }}
            >
              <LockKeyhole />
              {profile.listed ? gt`Public` : gt`Private`}
            </PillButton>
            <PillButton
              tone="ghost"
              onClick={() => {
                if (!profile.listed) {
                  setName(displayName);
                  setEditing(true);
                  return;
                }
                void navigator.clipboard.writeText(url).then(() => setCopied(true), setError);
              }}
            >
              <Share2 />
              {copied ? gt`Copied` : gt`Share`}
            </PillButton>
            <PillButton tone="ghost" aria-expanded={friends} onClick={() => setFriends(!friends)}>
              <UsersIcon />
              {gt`My friends`}
              {pending > 0 && " · " + pending}
            </PillButton>
          </div>
        )}
        {(editing) && profile && (
          <div className="mt-3 grid w-full max-w-sm gap-3 text-left">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void save({ action: "name", value: name });
              }}
              className="flex gap-2"
            >
              <Input
                aria-label={gt`Display name`}
                required
                maxLength={60}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <PillButton type="submit" disabled={busy}>
                {gt`Save`}
              </PillButton>
            </form>
            <label>
              <input
                type="checkbox"
                checked={profile.listed}
                disabled={busy}
                onChange={(e) => {
                  setCopied(false);
                  void save({ action: "visibility", value: e.target.checked });
                }}
              />{" "}
              {gt`Allow anyone with the link to view my profile`}
            </label>
            {profile.listed && (
              <PillButton onClick={() => void ensureLocalApi().shell.openExternal(url)}>
                {gt`Open shared profile`}
              </PillButton>
            )}
          </div>
        )}
      </section>

      {readFailure && (
        <div className="flex items-center gap-3 text-sm text-muted-foreground" role="status">
          <span>
            {readFailure === "unsupported"
              ? gt`This account service does not support public profiles or friends yet.`
              : gt`Profile temporarily unavailable.`}
          </span>
          <PillButton
            tone="ghost"
            onClick={() => {
              setReadFailure(null);
            }}
          >
            {gt`Retry`}
          </PillButton>
        </div>
      )}
      <InlineError error={error} />
      {friends && profile && (
        <SettingsBlock title={gt`My friends`}>
          <form
            className="my-3 flex flex-wrap gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void save({ action: "request", target: email });
            }}
          >
            <Input
              className="max-w-sm"
              aria-label={gt`Friend’s email`}
              placeholder={gt`Enter their PAC email`}
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
            <PillButton type="submit" disabled={busy}>
              {gt`Add friend`}
            </PillButton>
          </form>
          {profile.contacts.length === 0 && (
            <p className="text-sm text-muted-foreground">{gt`No friends or requests yet`}</p>
          )}
          {profile.contacts.map((c) => (
            <SettingsLine
              key={c.id}
              title={
                <button
                  onClick={() =>
                    void ensureLocalApi().shell.openExternal(PAC_WEBSITE_URL + "/profiles/" + c.id)
                  }
                >
                  {c.name}
                </button>
              }
              description={
                c.state === "friend"
                  ? gt`Friends`
                  : c.state === "sent"
                    ? gt`Request sent`
                    : gt`Wants to be your friend`
              }
              control={
                <div className="flex gap-2">
                  {c.state === "received" && (
                    <PillButton
                      disabled={busy}
                      onClick={() => void save({ action: "accept", target: c.id })}
                    >
                      {gt`Accept`}
                    </PillButton>
                  )}
                  <PillButton
                    disabled={busy}
                    tone="ghost"
                    onClick={() => void save({ action: "remove", target: c.id })}
                  >
                    {c.state === "received"
                      ? gt`Ignore`
                      : c.state === "sent"
                        ? gt`Withdraw`
                        : gt`Remove`}
                  </PillButton>
                </div>
              }
            />
          ))}
        </SettingsBlock>
      )}
      <ProfileActivity>
        <SettingsBlock title={gt`Connected computers`}>
          {!profile &&
            snapshot?.account.user?.email === user.email &&
            snapshot.computers.map((host) => (
              <SettingsLine
                key={host.id}
                leading={<MonitorIcon size={18} />}
                title={<button onClick={() => requestConnect(host)}>{host.label} ↗</button>}
              />
            ))}
          {profile?.computers.map((c) => {
            const host = snapshot?.computers.find((h) => h.id === c.id);
            const online = host && pacComputerListStatus(host, undefined, now);
            return (
              <SettingsLine
                key={c.id}
                leading={<MonitorIcon size={18} />}
                title={
                  host ? <button onClick={() => requestConnect(host)}>{c.name} ↗</button> : c.name
                }
                description={[
                  c.os,
                  online === "online" ? gt`Online` : online === "asleep" ? gt`Offline` : null,
                  c.lastSeen &&
                    gt`Last seen ${{ time: new Date(c.lastSeen).toLocaleString(locale) }}`,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                control={
                  <select
                    aria-label={gt`Who can see ${{ name: c.name }}`}
                    className="rounded-md bg-background p-2 text-sm"
                    value={c.audience}
                    disabled={busy}
                    onChange={(e) =>
                      void save({ action: "device", target: c.id, value: e.target.value })
                    }
                  >
                    <option value="private">{gt`Only me`}</option>
                    <option value="friends">{gt`Friends only`}</option>
                    <option value="public">{gt`Profile visitors`}</option>
                  </select>
                }
              />
            );
          })}
          {(profile
            ? profile.computers.length === 0
            : snapshot?.account.user?.email === user.email &&
              snapshot.computersLoaded &&
              !snapshot.computersError &&
              snapshot.computers.length === 0) && (
            <p className="py-3 text-muted-foreground">{gt`No computers connected yet`}</p>
          )}
        </SettingsBlock>
      </ProfileActivity>
    </>
  );
}
