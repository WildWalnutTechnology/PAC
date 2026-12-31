
import { TouchLoading } from "../cache/PhoneLoading";
import {
  isAssistanceDeviceCode,
  isAssistancePasscode,
  normalizeAssistanceContact,
  type PacAssistanceSettings,
  type PacAssistanceSettingsRequest,
} from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { ArrowLeftIcon, ChevronRightIcon, StarIcon } from "lucide-react";
import { useId, useState } from "react";
import { Checkbox } from "~/components/ui/checkbox";
import { Input } from "~/components/ui/input";
import { CopyPillButton, PillButton, Segmented } from "../settings/ui";
import { assistanceCode, type AssistanceStart } from "./remoteAssistance";
import type { AssistanceSource } from "./remoteAssistanceSource";
import { AssistanceFavorites, type AssistanceFavoritesCall } from "./AssistanceFavorites";

export type AssistanceSettingsCall = (
  request: PacAssistanceSettingsRequest,
) => Promise<PacAssistanceSettings>;

interface EntryProps {
  readonly source: AssistanceSource | null;
  readonly deviceId: string | undefined;
  readonly settings: AssistanceSettingsCall | undefined;
  readonly favorites: AssistanceFavoritesCall | undefined;
  readonly begin: (start: AssistanceStart) => void;
}

function PasscodeField(props: {
  readonly value: string;
  readonly change: (value: string) => void;
  readonly setup?: boolean;
}) {
  const gt = useGT();
  return (
    <label className="grid gap-2">
      {gt`Fixed passcode`}
      <Input
        type="password"
        value={props.value}
        autoComplete="new-password"
        spellCheck={false}
        maxLength={64}
        onChange={(event) => props.change(event.currentTarget.value)}
      />
      {props.setup && (
        <span className="text-xs leading-5 text-muted-foreground">
          {gt`Use 8–64 characters with at least one letter and one number. Use a unique code without spaces.`}
        </span>
      )}
    </label>
  );
}

/** Keep the optional fixed passcode in this form only. Joining always requires host approval. */
export function AssistanceEntry({ source, deviceId, settings, begin, favorites }: EntryProps) {
  const gt = useGT();
  const codeId = useId();
  const [browsing, setBrowsing] = useState(false);
  const [setup, setSetup] = useState<
    "loading" | "failed" | { saved: PacAssistanceSettings } | null
  >(null);
  const [method, setMethod] = useState<"once" | "device">("once");
  const [code, setCode] = useState("");
  const [passcode, setPasscode] = useState("");
  const [contact, setContact] = useState(false);
  if (setup === "loading")
    return (
      <p role="status">
        <TouchLoading page />
      </p>
    );
  if (setup && setup !== "failed" && settings && deviceId) {
    return (
      <AssistanceSetup
        deviceId={deviceId}
        settings={settings}
        initial={setup.saved}
        back={() => setSetup(null)}
        start={source ? (revision) => begin({ source, revision }) : null}
      />
    );
  }
  const normalized = code.trim().replaceAll(/[ -]/gu, "").toUpperCase();
  if (browsing && favorites) {
    return (
      <AssistanceFavorites
        call={favorites}
        code={method === "device" && isAssistanceDeviceCode(normalized) ? normalized : null}
        back={() => setBrowsing(false)}
        select={(selected) => {
          setCode(selected);
          setMethod("device");
          setContact(false);
          setPasscode("");
          setBrowsing(false);
        }}
      />
    );
  }
  const ready =
    method === "once"
      ? !!assistanceCode(normalized)
      : isAssistanceDeviceCode(normalized) && (contact || isAssistancePasscode(passcode));
  return (
    <>
      {settings && (
        <Segmented<"once" | "device">
          value={method}
          label={gt`Request access`}
          onChange={(next) => {
            setMethod(next);
            setPasscode("");
            setCode("");
            setContact(false);
          }}
          options={[
            { value: "once", label: gt`One-time code` },
            { value: "device", label: gt`Device ID` },
          ]}
        />
      )}
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (!ready) return;
          setPasscode("");
          if (method === "once") begin({ code: normalized });
          else
            begin({
              code: normalized,
              access: contact ? { type: "contact" } : { type: "fixed", passcode },
            });
        }}
      >
        <div className="grid gap-2">
          <div className="flex flex-wrap items-center justify-between gap-x-2">
            <label htmlFor={codeId}>
              {method === "once" ? gt`Assistance code` : gt`Device ID`}
            </label>
            {favorites && settings && (
              <PillButton
                tone="ghost"
                className="-mr-2 min-h-7 px-2 text-xs"
                onClick={() => {
                  setPasscode("");
                  setContact(false);
                  setBrowsing(true);
                }}
              >
                <StarIcon />
                {gt`Favorites`}
              </PillButton>
            )}
          </div>
          <Input
            id={codeId}
            value={code}
            maxLength={24}
            autoComplete="off"
            spellCheck={false}
            placeholder={method === "once" ? "0000 0000 0000" : "0000 0000 0000 0000"}
            onChange={(event) => {
              const next = event.currentTarget.value.toUpperCase();
              if (next.replaceAll(/[ -]/gu, "") !== normalized) {
                setPasscode("");
                setContact(false);
              }
              if (
                settings &&
                method === "once" &&
                isAssistanceDeviceCode(next.replaceAll(/[ -]/gu, ""))
              )
                setMethod("device");
              setCode(next);
            }}
          />
        </div>
        {method === "device" && (
          <>
            {!contact && <PasscodeField value={passcode} change={setPasscode} />}
            <label className="flex items-center gap-2">
              <Checkbox
                checked={contact}
                onCheckedChange={(next) => {
                  setContact(next);
                  setPasscode("");
                }}
              />
              {gt`I was invited with my PAC account`}
            </label>
          </>
        )}
        <PillButton type="submit" tone="primary" disabled={!ready}>{gt`Request access`}</PillButton>
      </form>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
        {source ? (
          <PillButton
            onClick={() => begin({ source })}
          >{gt`Get a code for this computer`}</PillButton>
        ) : (
          <p className="text-muted-foreground">{gt`To get a code, connect this device to a cloud computer and enable cloud control and screen access.`}</p>
        )}
        {settings && deviceId && (
          <PillButton
            tone="ghost"
            onClick={() => {
              setCode("");
              setPasscode("");
              setSetup("loading");
              void settings({ action: "read", deviceId })
                .then((saved) => setSetup({ saved }))
                .catch(() => setSetup("failed"));
            }}
          >
            {gt`Set up this computer`}
            <ChevronRightIcon />
          </PillButton>
        )}
      </div>
      {setup === "failed" && (
        <p
          role="alert"
          className="text-destructive"
        >{gt`Could not access the saved assistance settings. Try again.`}</p>
      )}
      <p className="text-xs leading-5 text-muted-foreground">
        {gt`Direct connections may reveal your IP address. File transfers require separate approval. Terminal, clipboard and audio are not shared.`}
      </p>
    </>
  );
}

function AssistanceSetup(props: {
  readonly initial: PacAssistanceSettings;
  readonly deviceId: string;
  readonly settings: AssistanceSettingsCall;
  readonly start: ((revision: string) => void) | null;
  readonly back: () => void;
}) {
  const gt = useGT();
  const [saved, setSaved] = useState(props.initial);
  const [editing, setEditing] = useState(!saved);
  const [method, setMethod] = useState<"fixed" | "contact">(saved?.access.type ?? "fixed");
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const email = normalizeAssistanceContact(value);
  const allowed = method === "contact" ? email !== null : isAssistancePasscode(value);
  const update = async (input: PacAssistanceSettingsRequest) => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    setValue("");
    try {
      const next = await props.settings(input);
      setSaved(next);
      setEditing(!next);
    } catch {
      setFailed(true);
    }
    setBusy(false);
  };
  return (
    <>
      <PillButton tone="ghost" disabled={busy} onClick={props.back}>
        <ArrowLeftIcon />
        {gt`Back`}
      </PillButton>
      <p className="text-muted-foreground">
        {gt`Saving a method does not open access. Allow requests for five minutes, then approve each connection yourself.`}
      </p>
      {!props.start && (
        <p>{gt`To get a code, connect this device to a cloud computer and enable cloud control and screen access.`}</p>
      )}
      {saved && !editing ? (
        <>
          <div className="space-y-1">
            <div className="text-xs text-muted-foreground">{gt`Device ID`}</div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <code className="select-text font-mono font-semibold tracking-wide">
                {saved.code.match(/.{4}/gu)?.join(" ")}
              </code>
              <CopyPillButton text={saved.code} compact ariaLabel={gt`Copy device ID`} />
            </div>
          </div>
          <div className="break-all">
            {saved.access.type === "fixed" ? gt`Fixed passcode` : <bdi>{saved.access.email}</bdi>}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <PillButton
              tone="primary"
              disabled={!props.start || busy}
              onClick={() => props.start?.(saved.revision)}
            >
              {gt`Allow requests for 5 minutes`}
            </PillButton>
            {props.start && (
              <PillButton
                disabled={busy}
                onClick={() => {
                  setMethod(saved.access.type);
                  setEditing(true);
                }}
              >{gt`Edit`}</PillButton>
            )}
            <PillButton
              tone="ghost"
              disabled={busy}
              onClick={() =>
                void update({
                  action: "forget",
                  deviceId: props.deviceId,
                  revision: saved.revision,
                })
              }
            >{gt`Forget`}</PillButton>
          </div>
        </>
      ) : (
        props.start && (
          <form
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              event.stopPropagation();
              if (!allowed || busy) return;
              void update({
                action: "save",
                deviceId: props.deviceId,
                revision: saved?.revision ?? null,
                access:
                  method === "contact" && email
                    ? { type: "contact", email }
                    : { type: "fixed", passcode: value },
              });
            }}
          >
            <Segmented<"fixed" | "contact">
              value={method}
              label={gt`Set up this computer`}
              disabled={busy}
              onChange={(next) => {
                setValue("");
                setMethod(next);
              }}
              options={[
                { value: "fixed", label: gt`Fixed passcode` },
                { value: "contact", label: gt`Invited account` },
              ]}
            />
            {method === "fixed" ? (
              <PasscodeField value={value} change={setValue} setup />
            ) : (
              <label className="grid gap-2">
                {gt`Helper’s PAC account email`}
                <Input
                  type="email"
                  value={value}
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={254}
                  onChange={(event) => setValue(event.currentTarget.value)}
                />
              </label>
            )}
            <div className="flex items-center gap-2">
              <PillButton
                type="submit"
                tone="primary"
                disabled={!allowed || busy}
              >{gt`Save`}</PillButton>
              {saved && (
                <PillButton
                  disabled={busy}
                  onClick={() => {
                    setValue("");
                    setEditing(false);
                  }}
                >
                  {(gt`Cancel`)}
                </PillButton>
              )}
            </div>
          </form>
        )
      )}
      {failed && (
        <p
          role="alert"
          className="text-destructive"
        >{gt`Could not access the saved assistance settings. Try again.`}</p>
      )}
    </>
  );
}
