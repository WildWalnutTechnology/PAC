import { trackSubmission } from "../submissionAnalytics";
import {
  CAPABILITY_PACKS,
  MCP_SERVER_PRESETS,
  PACKS,
  TOOLKIT,
  TOOLS,
  type McpServerPreset,
  type PackInfo,
  type ToolInfo,
} from "@t3tools/pac-contracts";
import { T, useGT } from "gt-react";
import {
  BookOpenIcon,
  CableIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  LockKeyholeIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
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
import { Spinner } from "~/components/ui/spinner";
import { Switch } from "~/components/ui/switch";

import { isPacApiError, type PacApi } from "../api";
import { usePacCompact } from "../shell/pacPhone";
import { PacCardSkeleton } from "../PacSkeletons";
import { ConnectorIcon } from "../settings/ConnectorCatalog";
import { AddServerDialog, OAuthDialog, useLocalizedPreset } from "../settings/ConnectorsPage";
import { useApiGet } from "./useApiGet";

type Step =
  | { readonly kind: "confirm"; readonly preset: McpServerPreset; readonly info: PackInfo }
  | { readonly kind: "connect"; readonly preset: McpServerPreset }
  | { readonly kind: "remove"; readonly preset: McpServerPreset }
  | { readonly kind: "info" | "permissions" | "review"; readonly preset: McpServerPreset };

/**
 * 能力: each row is one service your Agents can work with. Installing connects it (you sign in),
 * adds the guide Agents read and records the two as one thing, so the switch and Remove here act
 * on both. The parts stay visible in 设置 · 连接器 and 设置 · 技能.
 */
export function CapabilityPacks(props: { readonly api: PacApi | null; readonly query: string }) {
  const gt = useGT();
  const phone = usePacCompact();
  const localized = useLocalizedPreset();
  const { api } = props;
  const packs = useApiGet<{ packs: PackInfo[] }>(api, PACKS.list);
  const [step, setStep] = useState<Step | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async (
    id: string,
    action: "install" | "toggle" | "remove",
    request: (client: PacApi) => Promise<unknown>,
  ) => {
    if (api === null) return;
    setWorking(id);
    setError(null);
    try {
      await trackSubmission(api, `capability_${action}`, () => request(api));
    } catch (cause) {
      setError(isPacApiError(cause) ? cause.message : String(cause));
    }
    packs.reload();
    setWorking(null);
  };
  const install = (id: string) => run(id, "install", (client) => client.post(PACKS.item(id), {}));

  const query = props.query.trim().toLowerCase();
  const rows = CAPABILITY_PACKS.flatMap((pack) => {
    const preset = MCP_SERVER_PRESETS.find((entry) => entry.id === pack.id);
    const info = packs.data?.packs.find((entry) => entry.id === pack.id);
    if (!preset || !info) return [];
    const shown = localized(preset);
    return !query || `${shown.title} ${shown.description} ${shown.id}`.toLowerCase().includes(query)
      ? [{ preset: shown, info }]
      : [];
  });

  const status = (info: PackInfo) => {
    if (!info.enabled) return gt({ context: "a capability that is switched off" })`Off`;
    if (info.connector === "missing") return gt`Not connected. Repair to sign in again.`;
    if (info.guide === "missing") return gt`Its guide was removed. Repair to put it back.`;
    if (info.connector === "pending") return gt`Its tools changed. Review them to keep using it.`;
    if (info.connector === "down") return gt`The service is not answering.`;
    return gt`Tools: ${{ tools: info.tools }} · Can change data: ${{ writes: info.writeTools }} · Calls: ${{ calls: info.calls }}`;
  };
  const broken = (info: PackInfo) => info.connector === "missing" || info.guide === "missing";

  const inspected =
    step?.kind === "info" ? rows.find(({ preset }) => preset.id === step.preset.id) : undefined;
  const packDetails = (preset: McpServerPreset, info: PackInfo) => {
    const enabled = info.enabled && info.connector === "ok" && info.guide === "on";
    return (
      <Dialog open onOpenChange={(open) => !open && setStep(null)}>
        <DialogPopup data-pac-market-service="" variant="fullscreen" showCloseButton={false}>
          <header data-pac-market-head="">
            <button
              type="button"
              aria-label={gt`Back`}
              data-pac-phone-circle=""
              onClick={() => setStep(null)}
            >
              <ChevronLeftIcon size={21} />
            </button>
            <DialogTitle>{preset.title}</DialogTitle>
            <span className="size-11" />
          </header>
          <DialogPanel>
            <div data-pac-market-account="">
              <ConnectorIcon id={preset.id} title={preset.title} size="lg" />
              <div className="min-w-0 flex-1">
                <strong className="block truncate">{preset.title}</strong>
                <small className={enabled ? "text-pac-ok" : "text-muted-foreground"}>
                  {enabled ? gt`Connected` : status(info)}
                </small>
              </div>
              <Switch
                size="pac"
                checked={info.enabled}
                disabled={api === null || working !== null}
                onCheckedChange={(enabled) =>
                  void run(preset.id, "toggle", (client) =>
                    client.put(PACKS.state(preset.id), { enabled }),
                  )
                }
                aria-label={gt`Turn ${{ name: preset.title }} on or off`}
              />
            </div>
            <dl data-pac-market-specs="">
              <div>
                <dt>{gt`Tools`}</dt>
                <dd>{info.tools}</dd>
              </div>
              <div>
                <dt>{gt`Can change data`}</dt>
                <dd>{info.writeTools}</dd>
              </div>
              <div>
                <dt>{gt`Calls`}</dt>
                <dd>{info.calls}</dd>
              </div>
            </dl>
            <div data-pac-market-service-rows="">
              <p>
                <CableIcon size={21} />
                <span>{gt`Connector`}</span>
                <small>{preset.title}</small>
              </p>
              <p>
                <BookOpenIcon size={21} />
                <span>{gt`Skill guide`}</span>
                <small>{info.skill}</small>
              </p>
              <button type="button" onClick={() => setStep({ kind: "permissions", preset })}>
                <LockKeyholeIcon size={21} />
                <span>{gt`Tool permissions`}</span>
                <small>{info.tools}</small>
                <ChevronRightIcon size={16} />
              </button>
            </div>
            <p className="px-3 text-sm text-muted-foreground">{gt`Turning this off disables both the tools and the guide.`}</p>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <button
              type="button"
              data-pac-market-remove=""
              disabled={working !== null}
              onClick={() => setStep({ kind: "remove", preset })}
            >{gt`Remove capability`}</button>
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    );
  };
  const packBadge = (preset: McpServerPreset, info: PackInfo) => {
    if (working === preset.id) return <Spinner />;
    if (!info.installed)
      return (
        <button type="button" onClick={() => setStep({ kind: "confirm", preset, info })}>{gt({
          context: "verb, installs a capability",
        })`Install`}</button>
      );
    if (broken(info))
      return (
        <button
          type="button"
          disabled={api === null}
          onClick={() =>
            info.connector === "missing"
              ? setStep({ kind: "connect", preset })
              : void install(preset.id)
          }
        >{gt({ context: "verb, reinstalls a capability's missing part" })`Repair`}</button>
      );
    if (info.enabled && info.connector === "pending")
      return (
        <button type="button" onClick={() => setStep({ kind: "review", preset })}>{gt({
          context: "verb, looks at a service's changed tools",
        })`Review`}</button>
      );
    return (
      <button type="button" onClick={() => setStep({ kind: "info", preset })}>{gt`View`}</button>
    );
  };
  return (
    <div
      className={phone ? undefined : "flex flex-col gap-6"}
      data-pac-pack-link={phone && step?.kind === "connect" ? "" : undefined}
    >
      {phone ? (
        <div data-pac-market-art="capabilities">
          <h2>{gt`Let your assistant use services`}</h2>
          <p>{gt`Install a connector and its guide together.`}</p>
        </div>
      ) : (
        <p className="max-w-2xl text-sm leading-5.5 text-muted-foreground">
          <T>
            A capability gives your Agents one service to work with: the connection, a guide for
            using it well, and your sign-in. Install it once; turn it off or remove it here.
          </T>
        </p>
      )}
      {error ? (
        <p className="rounded-lg border border-destructive/30 bg-error-surface px-4 py-2 text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {phone && packs.error && !packs.data ? (
        <div role="alert" className="p-5 text-center text-muted-foreground">
          <p>{packs.error.message}</p>
          <button
            type="button"
            data-pac-market-refresh=""
            onClick={packs.reload}
          >{gt`Retry`}</button>
        </div>
      ) : packs.data === undefined ? (
        <PacCardSkeleton />
      ) : rows.length === 0 ? (
        <p className="py-10 text-center text-sm text-muted-foreground">
          <T>No capabilities match.</T>
        </p>
      ) : phone ? (
        <div className="mt-5">
          {rows.map(({ preset, info }) => (
            <div key={preset.id} data-pac-market-row="" data-pac-pack-row={preset.id}>
              <button
                type="button"
                onClick={() =>
                  info.installed
                    ? setStep({ kind: "info", preset })
                    : setStep({ kind: "confirm", preset, info })
                }
              >
                <ConnectorIcon id={preset.id} title={preset.title} size="lg" />
                <span>
                  <strong>{preset.title}</strong>
                  <small
                    data-warning={
                      info.installed && info.enabled && (broken(info) || info.connector !== "ok")
                        ? ""
                        : undefined
                    }
                  >
                    {info.installed ? status(info) : preset.description}
                  </small>
                </span>
              </button>
              <div data-pac-market-action="">{packBadge(preset, info)}</div>
            </div>
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,22rem),1fr))] gap-x-8">
          {rows.map(({ preset, info }) => (
            <div
              key={preset.id}
              role="group"
              aria-label={preset.title}
              className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-foreground/8 py-3"
              data-pac-pack-row={preset.id}
            >
              <ConnectorIcon id={preset.id} title={preset.title} size="lg" />
              <div className="min-w-40 flex-1">
                <p className="truncate text-sm font-medium text-foreground">{preset.title}</p>
                <p
                  className={
                    info.installed && info.enabled && (broken(info) || info.connector !== "ok")
                      ? "text-xs text-warning"
                      : "text-xs text-muted-foreground"
                  }
                >
                  {info.installed ? status(info) : preset.description}
                </p>
              </div>
              <div className="ml-auto flex shrink-0 items-center gap-2">
                {working === preset.id ? (
                  <Spinner className="size-4" />
                ) : !info.installed ? (
                  <Button size="sm" onClick={() => setStep({ kind: "confirm", preset, info })}>
                    {gt({ context: "verb, installs a capability" })`Install`}
                  </Button>
                ) : (
                  <>
                    {broken(info) ? (
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() =>
                          info.connector === "missing"
                            ? setStep({ kind: "connect", preset })
                            : void install(preset.id)
                        }
                      >
                        {gt({ context: "verb, reinstalls a capability's missing part" })`Repair`}
                      </Button>
                    ) : null}
                    {info.connector === "pending" && info.enabled ? (
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => setStep({ kind: "review", preset })}
                      >
                        {gt({ context: "verb, looks at a service's changed tools" })`Review`}
                      </Button>
                    ) : null}
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setStep({ kind: "remove", preset })}
                    >
                      <T>Remove</T>
                    </Button>
                    <Switch
                      size="pac"
                      checked={info.enabled}
                      disabled={api === null}
                      onCheckedChange={(enabled) =>
                        void run(preset.id, "toggle", (client) =>
                          client.put(PACKS.state(preset.id), { enabled }),
                        )
                      }
                      aria-label={gt`Turn ${{ name: preset.title }} on or off`}
                    />
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {inspected && packDetails(inspected.preset, inspected.info)}
      {step?.kind === "confirm" ? (
        <Dialog open onOpenChange={(open) => !open && setStep(null)}>
          <DialogPopup data-pac-task-dialog="" className="max-w-md">
            <DialogHeader>
              {phone && (
                <button
                  type="button"
                  aria-label={gt`Cancel`}
                  data-pac-phone-circle=""
                  onClick={() => setStep(null)}
                >
                  <XIcon size={21} />
                </button>
              )}
              <DialogTitle>{gt`Install ${{ name: step.preset.title }}`}</DialogTitle>
              {phone && (
                <>
                  <ConnectorIcon id={step.preset.id} title={step.preset.title} size="lg" />
                  <strong>{step.preset.title}</strong>
                </>
              )}
              <DialogDescription>{step.preset.description}</DialogDescription>
            </DialogHeader>
            <DialogPanel>
              <div className="flex flex-col gap-4 text-sm leading-5.5 text-muted-foreground">
                <div className="flex flex-col gap-1">
                  <span className="font-medium text-foreground">
                    <T>What gets installed</T>
                  </span>
                  <span>{gt`A connection to ${{ name: step.preset.title }}, so Agents can use its tools.`}</span>
                  <span>
                    <T>A guide that tells Agents how to work with it.</T>
                  </span>
                </div>
                <div className="flex flex-col gap-1">
                  <span className="font-medium text-foreground">
                    <T>What you provide</T>
                  </span>
                  <span>
                    {step.preset.connect.transport === "oauth" ? (
                      <T>
                        You sign in once in your browser. Pac keeps the sign-in on this computer,
                        encrypted.
                      </T>
                    ) : step.preset.secret ? (
                      <T>You paste one key. Pac keeps it on this computer, encrypted.</T>
                    ) : (
                      <T>Nothing. This service needs no sign-in.</T>
                    )}
                  </span>
                </div>
                <div className="flex flex-col gap-1">
                  <span className="font-medium text-foreground">
                    <T>What Agents may do</T>
                  </span>
                  <span>
                    <T>
                      Reading runs without asking. Anything that changes data follows the session's
                      permission mode. You can set each tool in Settings → Connectors.
                    </T>
                  </span>
                </div>
              </div>
            </DialogPanel>
            <DialogFooter>
              {!phone && (
                <Button variant="outline" onClick={() => setStep(null)}>
                  <T>Cancel</T>
                </Button>
              )}
              <Button
                onClick={() => {
                  if (step.info.connector === "missing")
                    return setStep({ kind: "connect", preset: step.preset });
                  setStep(null);
                  void install(step.preset.id);
                }}
              >
                <T>Continue</T>
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      ) : null}

      {step?.kind === "connect" ? (
        step.preset.connect.transport === "oauth" ? (
          <OAuthDialog
            preset={step.preset}
            title={step.preset.title}
            onClose={() => setStep(null)}
            onAdded={() => {
              setStep(null);
              void install(step.preset.id);
            }}
          />
        ) : (
          <AddServerDialog
            preset={step.preset}
            onSignIn={() => undefined}
            onClose={() => setStep(null)}
            onAdded={() => {
              setStep(null);
              void install(step.preset.id);
            }}
          />
        )
      ) : null}

      {step?.kind === "review" || step?.kind === "permissions" ? (
        <ReviewTools
          api={api}
          preset={step.preset}
          permissions={step.kind === "permissions"}
          onClose={() =>
            setStep(step.kind === "permissions" ? { kind: "info", preset: step.preset } : null)
          }
          onConfirmed={() => {
            setStep(null);
            packs.reload();
          }}
        />
      ) : null}

      <AlertDialog open={step?.kind === "remove"} onOpenChange={(open) => !open && setStep(null)}>
        <AlertDialogPopup
          bottomStickOnMobile={!phone}
          data-pac-market-alert={phone ? "" : undefined}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>
              {gt`Remove ${{ name: step?.kind === "remove" ? step.preset.title : "" }}?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                Its connection, saved sign-in and guide are removed together. Agents can no longer
                use it.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                if (step?.kind !== "remove") return;
                const { id } = step.preset;
                setStep(null);
                void run(id, "remove", (client) => client.delete(PACKS.item(id)));
              }}
            >
              <T>Remove</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}

/**
 * A service changed what its tools say or take. Agents are kept from them until you have seen the
 * new definitions, which is the same confirmation 设置 · 连接器 asks for, tool by tool.
 */
function ReviewTools(props: {
  readonly api: PacApi | null;
  readonly preset: McpServerPreset;
  readonly onClose: () => void;
  readonly onConfirmed: () => void;
  readonly permissions: boolean;
}) {
  const gt = useGT();
  const phone = usePacCompact();
  const tools = useApiGet<{ tools: ToolInfo[] }>(props.api, TOOLS.list);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = (tools.data?.tools ?? []).filter(
    (tool) => tool.provider === props.preset.id && (props.permissions || tool.state === "pending"),
  );
  const confirm = async () => {
    if (props.api === null || props.permissions) return;
    setBusy(true);
    setError(null);
    try {
      for (const tool of pending) await props.api.post(TOOLKIT.confirm(tool.name), {});
      props.onConfirmed();
    } catch (cause) {
      setError(isPacApiError(cause) ? cause.message : String(cause));
      tools.reload();
    }
    setBusy(false);
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && props.onClose()}>
      <DialogPopup
        className={phone ? undefined : "max-w-md"}
        variant={phone ? "fullscreen" : "default"}
        showCloseButton={!phone}
        data-pac-market-review={phone ? "" : undefined}
      >
        {phone && (
          <header data-pac-market-head="">
            <button
              type="button"
              aria-label={gt`Back`}
              data-pac-phone-circle=""
              disabled={busy}
              onClick={props.onClose}
            >
              <ChevronLeftIcon size={21} />
            </button>
            <DialogTitle>{props.permissions ? gt`Tool permissions` : gt`Tool changes`}</DialogTitle>
            <span className="size-11" />
          </header>
        )}
        <DialogHeader>
          {phone ? (
            <>
              <ConnectorIcon id={props.preset.id} title={props.preset.title} size="lg" />
              <strong>{props.preset.title}</strong>
            </>
          ) : (
            <DialogTitle>{gt`Changes to ${{ name: props.preset.title }}`}</DialogTitle>
          )}
          {!props.permissions && (
            <DialogDescription>
              <T>
                These tools are new or changed what they say or take. Agents cannot use them until
                you confirm.
              </T>
            </DialogDescription>
          )}
        </DialogHeader>
        <DialogPanel>
          {tools.error && !tools.data ? (
            <div role="alert">
              {tools.error.message}
              <button
                type="button"
                data-pac-market-refresh=""
                onClick={tools.reload}
              >{gt`Retry`}</button>
            </div>
          ) : tools.data === undefined ? (
            <Spinner className="size-4" />
          ) : pending.length === 0 && phone ? (
            <p>{gt`No tools to show.`}</p>
          ) : (
            <ul className="flex max-h-72 flex-col gap-3 overflow-y-auto text-sm leading-5.5">
              {pending.map((tool) => (
                <li key={tool.name} className="flex flex-col">
                  <span className="flex items-center gap-2 text-foreground">
                    <span className="min-w-0 break-all font-mono text-xs">{tool.name}</span>
                    <span className="shrink-0 rounded-full border border-foreground/12 px-1.5 py-px text-3xs leading-4 text-muted-foreground">
                      {props.permissions
                        ? tool.readOnly
                          ? gt`Read only`
                          : gt`Changes data`
                        : tool.pendingReason === "new"
                          ? gt({ context: "a tool the service added" })`New`
                          : gt({ context: "a tool whose definition changed" })`Changed`}
                    </span>
                    {tool.readOnly || props.permissions ? null : (
                      <span className="shrink-0 rounded-full border border-foreground/12 px-1.5 py-px text-3xs leading-4 text-muted-foreground">
                        <T>Changes data</T>
                      </span>
                    )}
                  </span>
                  <span className="text-muted-foreground">{tool.description}</span>
                </li>
              ))}
            </ul>
          )}
          {error ? <p className="mt-3 text-sm text-destructive">{error}</p> : null}
        </DialogPanel>
        {!props.permissions && (
          <DialogFooter>
            {!phone && (
              <Button variant="outline" disabled={busy} onClick={props.onClose}>
                <T>Cancel</T>
              </Button>
            )}
            <Button disabled={busy || pending.length === 0} onClick={() => void confirm()}>
              <T>Confirm all</T>
            </Button>
          </DialogFooter>
        )}
      </DialogPopup>
    </Dialog>
  );
}
