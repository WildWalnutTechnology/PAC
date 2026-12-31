import { trackSubmission } from "../submissionAnalytics";
import { PacMorphIcon } from "~/pac/PacMorphIcon";
import { SCRATCH_PROJECT_TITLE } from "@t3tools/client-runtime/state/scratch-project-title";
import {
  BOTS_EXTRA,
  SECRETS,
  TOOLKIT,
  secretNameProblem,
  type ImConnection,
  type McpServerInfo,
  type PacSecretInfo,
  type PacSecretKind,
  type PacSecretListResponse,
  type PacSecretReveal,
  type PacSecretScope,
  type PacSecretScopes,
} from "@t3tools/pac-contracts";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages, useLocale } from "gt-react";
import {
  FileTextIcon,
  GlobeIcon,
  KeyRoundIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  Trash2Icon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { SecretsSettingsPanel } from "~/components/settings/SecretsSettings";
import { useScopedSettings } from "~/components/settings/useScopedSettings";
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
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Spinner } from "~/components/ui/spinner";
import { Checkbox } from "~/components/ui/checkbox";
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";
import { cn } from "~/lib/utils";

import { PacSearchInput } from "../PacSearchInput";
import { pacRelativeTime } from "../shell/relativeTime.logic";
import { usePacApi, usePacComputer, usePacResource } from "../usePacApi";
import type { PacSettingsPageProps } from "./index";
import {
  CollapsibleSettingsBlock,
  InlineError,
  MiniBadge,
  PillButton,
  ScopeTag,
  Segmented,
  SettingsBlock,
  SettingsLine,
  SettingsNote,
  SettingsPageBody,
  moveGroupFocus,
} from "./ui";
import {
  filterVaultItems,
  generateStrongPassword,
  groupVaultEntries,
  shouldForceOpenSecretProviders,
  vaultConnectorEntries,
  vaultImEntries,
  vaultItemEnvVar,
  vaultItemHost,
  vaultItemKind,
  vaultSettingsEntries,
  type VaultEntry,
  type VaultFilterKind,
  type VaultGroup,
} from "./vault.logic";

type Editing = {
  readonly secret: PacSecretInfo | null;
  readonly initialKind?: PacSecretKind;
} | null;

const scopeValue = (scope: PacSecretScope) =>
  scope.kind === "all" ? "all" : `${scope.kind}:${scope.id}`;

function scopeLabel(scope: PacSecretScope, title: string | null, gt: ReturnType<typeof useGT>) {
  if (scope.kind === "all") return gt`All sessions and BOTS`;
  if (scope.kind === "bot") return gt`BOTS · ${{ name: title ?? gt`removed` }}`;
  if (title === SCRATCH_PROJECT_TITLE) return gt`Sessions without a project`;
  return gt`Project · ${{ name: title ?? gt`removed` }}`;
}

function environmentBinding(
  name: string,
  target: PacSecretInfo["envScope"],
  gt: ReturnType<typeof useGT>,
) {
  const variable = gt`Environment variable · ${{ name }}`;
  // Two projects can have the same title and inject the same variable.
  return target ? `${variable} → ${scopeLabel(target, target.label, gt)} · ${target.id}` : variable;
}

function KindIcon(props: { readonly kind: PacSecretKind; readonly className?: string }) {
  if (props.kind === "login") return <GlobeIcon className={props.className} />;
  if (props.kind === "note") return <FileTextIcon className={props.className} />;
  return <KeyRoundIcon className={props.className} />;
}

/**
 * 密码箱: unified local encrypted vault for the cloud computer (website logins + 2FA, API keys /
 * env vars, and secure notes), with built-in MCP access and zero secondary login.
 */
export default function SecretsPage({ rest }: PacSettingsPageProps) {
  const gt = useGT();
  const locale = useLocale();
  const messages = useMessages();
  const navigate = useNavigate();
  const hash = useLocation({ select: (location) => location.hash });
  const { computer } = usePacComputer();
  const api = usePacApi();
  const list = usePacResource<PacSecretListResponse>(SECRETS.list);
  const servers = usePacResource<{ servers: McpServerInfo[] }>(TOOLKIT.servers);
  const connections = usePacResource<{ connections: ImConnection[] }>(BOTS_EXTRA.imConnections);
  // ACO builds without the optional IM route still have a working vault. Do not
  // mistake permission failures or a missing connection for an unsupported route.
  const connectionError =
    connections.error?.status === 404 &&
    connections.error.originalMessage === `No PAC route ${BOTS_EXTRA.imConnections}.`
      ? null
      : connections.error;
  const settings = useScopedSettings();

  const [filterKind, setFilterKind] = useState<VaultFilterKind>("all");
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<Editing>(null);
  const [viewing, setViewing] = useState<PacSecretInfo | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [now] = useState(() => Date.now());
  const [deleting, setDeleting] = useState<PacSecretInfo | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);

  const forceOpenProviders = shouldForceOpenSecretProviders(rest, hash);
  const secretProviders = settings.secretProviders ?? {};
  const configuredProviderCount = Object.keys(secretProviders).length;
  const secrets = list.data?.secrets ?? [];
  const filtered = filterVaultItems(secrets, { kind: filterKind, query });

  const counts = {
    all: secrets.length,
    login: secrets.filter((item) => vaultItemKind(item) === "login").length,
    api_key: secrets.filter((item) => vaultItemKind(item) === "api_key").length,
    note: secrets.filter((item) => vaultItemKind(item) === "note").length,
  };

  const kindLabel: Record<PacSecretKind, string> = {
    login: gt`Login`,
    api_key: gt`API key`,
    note: gt`Secure note`,
  };

  const lastUsed = (iso: string | null) => {
    if (iso === null) return gt`Never used`;
    const time = pacRelativeTime(Date.parse(iso), now);
    switch (time.kind) {
      case "now":
        return gt`Just now`;
      case "minutes":
        return gt`${{ count: time.count }} min ago`;
      case "hours":
        return gt`${{ count: time.count }} h ago`;
      case "yesterday":
        return gt`Yesterday`;
      case "days":
        return gt`${{ count: time.count }} days ago`;
      default:
        return time.at.toLocaleDateString(locale, { month: "short", day: "numeric" });
    }
  };

  const remove = async (secret: PacSecretInfo) => {
    if (api === null) return;
    setDeletingBusy(true);
    setError(null);
    try {
      await api.delete(SECRETS.item(secret.id));
      if (viewing?.id === secret.id) setViewing(null);
      setDeleting(null);
      list.reload();
    } catch (cause) {
      setError(cause);
    }
    setDeletingBusy(false);
  };

  const elsewhere = groupVaultEntries([
    ...vaultSettingsEntries(settings, messages),
    ...vaultConnectorEntries(servers.data?.servers ?? [], gt`Signed-in account`),
    ...vaultImEntries(connections.data?.connections ?? []),
  ]);
  const featureEntries = elsewhere.flatMap(({ entries }) => entries);
  const groupLabel: Record<VaultGroup, string> = {
    models: gt`Models and Agents`,
    connectors: gt`Connectors`,
    code: gt`Code hosting`,
    bots: gt`BOTS chat channels`,
    devices: gt`Device hosts`,
    voice: gt`Voice input`,
  };
  const providerLabels = new Map<string, string>(
    Object.entries(secretProviders).map(([id, provider]) => [id, provider.label]),
  );
  const held = (entry: VaultEntry) =>
    entry.source.kind === "reference"
      ? gt`Read from ${{ source: providerLabels.get(entry.source.provider) ?? entry.source.provider }}`
      : entry.source.kind === "oauth"
        ? gt`Signed in, renewed automatically`
        : gt`Saved on this computer`;

  const filterChips: ReadonlyArray<{ readonly id: VaultFilterKind; readonly label: string }> = [
    { id: "all", label: gt`All (${{ count: counts.all }})` },
    { id: "login", label: gt`Logins (${{ count: counts.login }})` },
    { id: "api_key", label: gt`API keys (${{ count: counts.api_key }})` },
    { id: "note", label: gt`Notes (${{ count: counts.note }})` },
  ];

  return (
    <SettingsPageBody
      title={gt`Vault`}
      tag={<ScopeTag scope="computer" computer={computer} />}
      description={gt`Logins, API keys and notes are encrypted on this computer.`}
      actions={
        <PillButton
          tone="primary"
          disabled={api === null}
          onClick={() =>
            setEditing({
              secret: null,
              initialKind: filterKind === "all" ? "login" : filterKind,
            })
          }
        >
          <PlusIcon />
          <T>Add item</T>
        </PillButton>
      }
    >
      <SettingsBlock>
        {(secrets.length > 0 || query || filterKind !== "all") && (
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3">
            <PacSearchInput
              className="min-w-[min(100%,220px)] flex-1"
              aria-label={gt`Search vault`}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape" && !event.nativeEvent.isComposing && query) {
                  event.stopPropagation();
                  setQuery("");
                }
              }}
            />
            <div
              role="tablist"
              onKeyDown={moveGroupFocus}
              aria-label={gt`Filter by type`}
              className="flex flex-wrap items-center gap-1"
            >
              {filterChips.map((chip) => {
                const active = filterKind === chip.id;
                return (
                  <button
                    key={chip.id}
                    type="button"
                    role="tab"
                    tabIndex={active ? 0 : -1}
                    aria-selected={active}
                    onClick={() => setFilterKind(chip.id)}
                    className={cn(
                      "min-h-8 rounded-full px-3 text-pac-sm font-medium transition-colors outline-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset",
                      active
                        ? "bg-pac-action text-pac-ink"
                        : "border border-foreground/10 text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {chip.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {list.data === undefined && list.loading && !list.error ? (
          <div className="py-6">
            <Spinner size="sm" />
          </div>
        ) : null}

        {filtered.map((secret) => {
          const kind = vaultItemKind(secret);
          const envVar = vaultItemEnvVar(secret);
          const host = vaultItemHost(secret.url);
          const subtitleParts = [
            secret.username,
            host,
            secret.refOnly
              ? gt`${{ label: kindLabel[kind] }} reference`
              : kind === "note"
                ? gt`Secure note`
                : null,
          ].filter((part): part is string => Boolean(part));

          return (
            <div
              key={secret.id}
              data-pac-vault-item={secret.id}
              data-pac-settings-row=""
              className="grid min-h-[60px] grid-cols-[minmax(0,1fr)_auto] @min-[32rem]:grid-cols-[minmax(0,2fr)_minmax(0,1.2fr)_auto] items-center gap-4 border-b border-foreground/6 py-2.5 text-sm"
            >
              <button
                type="button"
                disabled={secret.refOnly}
                onClick={() => setViewing(secret)}
                className="flex min-w-0 items-center gap-3 text-left outline-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
              >
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-foreground/10 bg-secondary/60 text-muted-foreground">
                  <KindIcon kind={kind} className="size-4" />
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex items-center gap-2">
                    <span className="truncate font-medium text-foreground">{secret.name}</span>
                    {envVar && !secret.envScope ? (
                      <MiniBadge className="max-w-full truncate font-mono text-xs">
                        {envVar}
                      </MiniBadge>
                    ) : null}
                    {secret.hasTotp ? (
                      <MiniBadge tone="ok">
                        <ShieldCheckIcon className="size-2.5" />
                        2FA
                      </MiniBadge>
                    ) : null}
                  </span>
                  <span className="truncate text-xs text-muted-foreground">
                    {subtitleParts.length > 0 ? subtitleParts.join(" · ") : kindLabel[kind]}
                  </span>
                  {envVar && secret.envScope && (
                    <span className="wrap-anywhere text-xs text-muted-foreground">
                      {environmentBinding(envVar, secret.envScope, gt)}
                    </span>
                  )}
                </span>
              </button>

              <span className="row-start-2 @min-[32rem]:row-auto flex min-w-0 flex-col gap-0.5 text-xs text-muted-foreground">
                <span className="wrap-anywhere">
                  {scopeLabel(secret.scope, secret.scopeLabel, gt)}
                </span>
                <span className="truncate text-muted-foreground/80">
                  {lastUsed(secret.lastUsedAt)}
                </span>
              </span>

              <span className="col-start-2 row-start-1 row-span-2 @min-[32rem]:col-auto @min-[32rem]:row-auto flex shrink-0 items-center justify-end gap-1">
                {!secret.refOnly ? (
                  <>
                    <button
                      type="button"
                      aria-label={gt`View ${{ name: secret.name }}`}
                      className="inline-grid size-8 place-items-center rounded-lg pointer-coarse:size-11 text-muted-foreground hover:bg-secondary hover:text-foreground"
                      onClick={() => setViewing(secret)}
                    >
                      <PacMorphIcon name="reveal" size={14} />
                    </button>
                    <button
                      type="button"
                      aria-label={gt`Edit ${{ name: secret.name }}`}
                      className="inline-grid size-8 place-items-center rounded-lg pointer-coarse:size-11 text-muted-foreground hover:bg-secondary hover:text-foreground"
                      onClick={() => setEditing({ secret })}
                    >
                      <PencilIcon className="size-3.5" />
                    </button>
                  </>
                ) : null}
                <button
                  type="button"
                  aria-label={gt`Delete ${{ name: secret.name }}`}
                  className="inline-grid size-8 place-items-center rounded-lg pointer-coarse:size-11 text-muted-foreground hover:bg-secondary hover:text-destructive"
                  onClick={() => setDeleting(secret)}
                >
                  <Trash2Icon className="size-3.5" />
                </button>
              </span>
            </div>
          );
        })}

        {list.data && secrets.length === 0 ? (
          <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-foreground/12 px-6 py-10 text-center">
            <KeyRoundIcon className="size-6 text-muted-foreground/70" />
            <div className="flex flex-col gap-1">
              <p className="text-sm font-medium text-foreground">
                <T>Your vault is empty</T>
              </p>
              <p className="max-w-md text-sm leading-5.5 text-muted-foreground">
                <T>Save a login, an API key or a private note. Choose which sessions can use it.</T>
              </p>
            </div>
          </div>
        ) : list.data && filtered.length === 0 ? (
          <SettingsLine
            title={gt`No items match your search or filter.`}
            control={
              <PillButton
                onClick={() => {
                  setQuery("");
                  setFilterKind("all");
                }}
              >
                <T>Clear filters</T>
              </PillButton>
            }
          />
        ) : list.data ? (
          <SettingsNote>
            <T>
              Agents in scope can request items through MCP. Tool permissions still apply. Only keys
              with automatic injection enabled are added to new session environments.
            </T>
          </SettingsNote>
        ) : null}
        <InlineError error={error ?? list.error} />
      </SettingsBlock>

      {featureEntries.length > 0 ? (
        <CollapsibleSettingsBlock
          title={gt`Saved in PAC features (${{ count: featureEntries.length }})`}
          description={gt`Keys saved separately in Agent, connector, code, BOTS, device or voice settings.`}
        >
          <div className="flex flex-col">
            {featureEntries.map((entry) => (
              <div
                key={entry.id}
                data-pac-vault-entry={entry.id}
                data-pac-settings-row=""
                className="grid min-h-[48px] grid-cols-[1.6fr_auto_1.4fr_40px] items-center gap-4 border-b border-foreground/6 text-sm"
              >
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-foreground">{entry.owner}</span>
                  <span className="truncate font-mono text-xs text-muted-foreground">
                    {entry.name}
                  </span>
                </span>
                <MiniBadge>{groupLabel[entry.group]}</MiniBadge>
                <span className="truncate text-xs text-muted-foreground">{held(entry)}</span>
                <span className="flex justify-end">
                  <button
                    type="button"
                    aria-label={gt`Manage ${{ name: `${entry.owner} ${entry.name}` }}`}
                    className="rounded p-1 text-muted-foreground hover:text-foreground"
                    onClick={() => void navigate({ to: entry.manage })}
                  >
                    <PencilIcon className="size-3.5" />
                  </button>
                </span>
              </div>
            ))}
            <InlineError error={servers.error ?? connectionError} />
          </div>
        </CollapsibleSettingsBlock>
      ) : (
        <InlineError error={servers.error ?? connectionError} />
      )}

      <CollapsibleSettingsBlock
        title={gt`External secret sources (1Password)`}
        description={gt`Optional. Read Agent credentials from 1Password instead of storing them on this computer.`}
        defaultOpen={configuredProviderCount > 0}
        forceOpen={forceOpenProviders}
      >
        <div className="-mx-4 [&>div]:!p-0">
          <SecretsSettingsPanel />
        </div>
      </CollapsibleSettingsBlock>

      <Dialog open={viewing !== null} onOpenChange={(open) => !open && setViewing(null)}>
        <DialogPopup className="max-w-md">
          {viewing !== null ? (
            <SecretRevealDialog
              secret={viewing}
              onEdit={() => {
                const target = viewing;
                setViewing(null);
                setEditing({ secret: target });
              }}
              onClose={() => setViewing(null)}
            />
          ) : null}
        </DialogPopup>
      </Dialog>

      <Dialog open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        <DialogPopup data-pac-task-dialog="" className="max-w-lg">
          {editing !== null ? (
            <SecretForm
              secret={editing.secret}
              initialKind={editing.initialKind}
              onDone={() => {
                setEditing(null);
                list.reload();
              }}
            />
          ) : null}
        </DialogPopup>
      </Dialog>

      <AlertDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open && !deletingBusy) setDeleting(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{gt`Delete “${{ name: deleting?.name ?? "" }}”?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {deleting?.envVar && deleting.envScope && (
                <span className="block wrap-anywhere">
                  {environmentBinding(deleting.envVar, deleting.envScope, gt)}
                </span>
              )}
              <T>
                This encrypted entry (including any saved password, key or 2FA secret) will be
                permanently removed from this cloud computer.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" disabled={deletingBusy} />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={deletingBusy || api === null}
              onClick={() => {
                if (deleting) void remove(deleting);
              }}
            >
              <T>Delete</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </SettingsPageBody>
  );
}

function CopyButton(props: { readonly value: string; readonly label: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard.writeText(props.value).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };
  return (
    <button
      type="button"
      aria-label={props.label}
      onClick={copy}
      className="inline-grid size-8 place-items-center rounded-lg pointer-coarse:size-11 text-muted-foreground hover:bg-secondary hover:text-foreground"
    >
      <PacMorphIcon name={copied ? "check" : "copy"} size={14} />
    </button>
  );
}

function SecretRevealDialog(props: {
  readonly secret: PacSecretInfo;
  readonly onEdit: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const api = usePacApi();
  const kind = vaultItemKind(props.secret);
  const envVar = vaultItemEnvVar(props.secret);
  const [revealed, setRevealed] = useState<PacSecretReveal | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [showPlain, setShowPlain] = useState(kind === "note");
  const [remaining, setRemaining] = useState<number | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads decrypted secret on demand and ticks TOTP refresh timer while dialog is mounted
  useEffect(() => {
    if (api === null) return;
    let active = true;
    let timer: number | undefined;

    const load = () => {
      void api
        .post<PacSecretReveal>(SECRETS.reveal(props.secret.id), {})
        .then((data) => {
          if (!active) return;
          setRevealed(data);
          setRemaining(data.totpRemainingSeconds);
          setError(null);
          setLoading(false);
          if (data.hasTotp && data.totpRemainingSeconds !== null) {
            let left = data.totpRemainingSeconds;
            const tick = () => {
              if (!active) return;
              if (left <= 1) {
                load();
              } else {
                left -= 1;
                setRemaining(left);
                timer = window.setTimeout(tick, 1000);
              }
            };
            timer = window.setTimeout(tick, 1000);
          }
        })
        .catch((cause) => {
          if (!active) return;
          setRevealed(null);
          setError(cause);
          setLoading(false);
        });
    };

    load();
    return () => {
      active = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [api, props.secret.id]);

  const valueLabel =
    kind === "login" ? gt`Password` : kind === "note" ? gt`Content` : gt`API key value`;

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <span className="flex items-center gap-2">
            <KindIcon kind={kind} className="size-4 shrink-0 text-muted-foreground" />
            <span className="truncate">{props.secret.name}</span>
          </span>
        </DialogTitle>
        <DialogDescription>
          {scopeLabel(props.secret.scope, props.secret.scopeLabel, gt)}
          {envVar && (
            <span className="block wrap-anywhere">
              {environmentBinding(envVar, props.secret.envScope, gt)}
            </span>
          )}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="flex flex-col gap-3">
          {props.secret.url ? (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-foreground/8 px-3 py-2">
              <div className="flex min-w-0 flex-col">
                <span className="text-xs text-muted-foreground">{gt`URL`}</span>
                <span className="truncate text-sm text-foreground">{props.secret.url}</span>
              </div>
              <CopyButton value={props.secret.url} label={gt`Copy URL`} />
            </div>
          ) : null}

          {props.secret.username ? (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-foreground/8 px-3 py-2">
              <div className="flex min-w-0 flex-col">
                <span className="text-xs text-muted-foreground">{gt`Username`}</span>
                <span className="truncate font-mono text-sm text-foreground">
                  {props.secret.username}
                </span>
              </div>
              <CopyButton value={props.secret.username} label={gt`Copy username`} />
            </div>
          ) : null}

          {api !== null && loading && revealed === null ? (
            <div className="flex items-center gap-2 py-4 text-xs text-muted-foreground">
              <Spinner size="sm" />
              <T>Decrypting...</T>
            </div>
          ) : null}

          {api !== null && revealed ? (
            <>
              <div className="flex items-start justify-between gap-2 rounded-lg border border-foreground/8 px-3 py-2">
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="text-xs text-muted-foreground">{valueLabel}</span>
                  {showPlain ? (
                    <span className="break-all whitespace-pre-wrap font-mono text-sm text-foreground">
                      {revealed.value}
                    </span>
                  ) : (
                    <span className="tracking-widest text-muted-foreground">••••••••••••</span>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-0.5">
                  {kind !== "note" ? (
                    <button
                      type="button"
                      aria-label={showPlain ? gt`Hide value` : gt`Show value`}
                      onClick={() => setShowPlain((v) => !v)}
                      className="inline-grid size-8 place-items-center rounded-lg pointer-coarse:size-11 text-muted-foreground hover:bg-secondary hover:text-foreground"
                    >
                      <PacMorphIcon name={showPlain ? "hide" : "reveal"} size={14} />
                    </button>
                  ) : null}
                  <CopyButton value={revealed.value} label={gt`Copy value`} />
                </div>
              </div>

              {revealed.totpCode ? (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-pac-ok/25 bg-pac-ok/[0.04] px-3 py-2">
                  <div className="flex min-w-0 flex-col">
                    <span className="text-xs text-muted-foreground">
                      {gt`Two-step code (2FA) · ${{ seconds: remaining ?? 30 }}s`}
                    </span>
                    <span className="font-mono text-lg font-semibold tracking-widest text-foreground">
                      {`${revealed.totpCode.slice(0, 3)} ${revealed.totpCode.slice(3)}`}
                    </span>
                  </div>
                  <CopyButton value={revealed.totpCode} label={gt`Copy 2FA code`} />
                </div>
              ) : null}

              {revealed.notes ? (
                <div className="flex flex-col gap-1 rounded-lg border border-foreground/8 px-3 py-2">
                  <span className="text-xs text-muted-foreground">{gt`Notes`}</span>
                  <p className="whitespace-pre-wrap text-xs leading-5 text-foreground">
                    {revealed.notes}
                  </p>
                </div>
              ) : null}
            </>
          ) : null}

          <InlineError error={api === null ? new Error(gt`This computer is offline.`) : error} />
        </div>
      </DialogPanel>
      <DialogFooter>
        <Button variant="outline" onClick={props.onEdit}>
          <PencilIcon className="size-3.5" />
          <T>Edit</T>
        </Button>
        <Button onClick={props.onClose}>
          <T>Done</T>
        </Button>
      </DialogFooter>
    </>
  );
}

function SecretForm(props: {
  readonly secret: PacSecretInfo | null;
  readonly initialKind?: PacSecretKind | undefined;
  readonly onDone: () => void;
}) {
  const gt = useGT();
  const api = usePacApi();
  const scopes = usePacResource<PacSecretScopes>(SECRETS.scopes, { reportRefreshErrors: true });
  const editing = props.secret !== null;
  const initialKind = props.secret ? vaultItemKind(props.secret) : (props.initialKind ?? "login");
  const [kind, setKind] = useState<PacSecretKind>(initialKind);
  const changingKind = editing && initialKind !== kind;
  const [name, setName] = useState(props.secret?.name ?? "");
  const [url, setUrl] = useState(props.secret?.url ?? "");
  const [username, setUsername] = useState(props.secret?.username ?? "");
  // Keep the drafts separate so switching to a note never reveals a hidden password or key.
  const [values, setValues] = useState<Partial<Record<PacSecretKind, string>>>({});
  const value = values[kind] ?? "";
  const setValue = (next: string) => setValues((previous) => ({ ...previous, [kind]: next }));
  const [showValue, setShowValue] = useState(false);
  const [envVar, setEnvVar] = useState(props.secret ? (vaultItemEnvVar(props.secret) ?? "") : "");
  const [inject, setInject] = useState(envVar !== "");
  const [envTouched, setEnvTouched] = useState(editing);
  const [totpSecret, setTotpSecret] = useState("");
  const [notes, setNotes] = useState("");
  const [removeNotes, setRemoveNotes] = useState(false);
  const initialScope = props.secret ? scopeValue(props.secret.scope) : "all";
  const [scope, setScope] = useState<string | null>(initialScope);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const envProblem = !inject || !envVar.trim() ? null : secretNameProblem(envVar.trim());
  const option = (target: PacSecretScope, title: string | null) => ({
    value: scopeValue(target),
    label: scopeLabel(target, title, gt),
    target,
  });
  const targets = [
    ...(scopes.data?.projects ?? []).map((project) =>
      option({ kind: "project", id: project.id }, project.title),
    ),
    ...(scopes.data?.bots ?? []).map((bot) => option({ kind: "bot", id: bot.id }, bot.name)),
    option({ kind: "all" }, null),
  ];
  const counts = new Map<string, number>();
  for (const item of targets) counts.set(item.label, (counts.get(item.label) ?? 0) + 1);
  const options = targets.map((item) =>
    item.target.kind !== "all" && counts.get(item.label) !== 1
      ? { ...item, label: `${item.label} · ${item.target.id}` }
      : item,
  );
  const selected = options.find((item) => item.value === scope);
  const unchangedScope = props.secret !== null && initialScope === scope;
  const scopesReady = scopes.data !== undefined && !scopes.loading && !scopes.error;
  const unavailable = scope !== null && !selected && scopesReady;
  const injection = kind === "api_key" && inject ? envVar.trim() : null;

  const handleNameChange = (next: string) => {
    setName(next);
    if (kind === "api_key" && !envTouched) {
      const candidate = next
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9_]/gu, "_");
      if (candidate && secretNameProblem(candidate) === null) setEnvVar(candidate);
      else if (next.trim() === "") setEnvVar("");
    }
  };

  const submit = async () => {
    if (api === null || !canSave || (!unchangedScope && !selected)) return;
    setBusy(true);
    setError(null);
    try {
      const body = {
        kind,
        name: name.trim(),
        // Omitted fields keep the server's current grants, even if another device narrowed them.
        ...(!unchangedScope && selected ? { scope: selected.target } : {}),
        url: kind === "note" ? null : url.trim() || null,
        username: kind === "login" ? username.trim() || null : null,
        ...(!props.secret || changingKind || injection !== vaultItemEnvVar(props.secret)
          ? { envVar: injection }
          : {}),
        ...(value === "" ? {} : { value }),
        ...(kind === "login" && totpSecret.trim() ? { totpSecret: totpSecret.trim() } : {}),
        // Omitting notes keeps the encrypted value. Only an explicit removal may send null.
        ...(kind === "note"
          ? {}
          : removeNotes
            ? { notes: null }
            : notes.trim()
              ? { notes: notes.trim() }
              : {}),
      };
      await trackSubmission(api, "vault_save", () =>
        props.secret ? api.put(SECRETS.item(props.secret.id), body) : api.post(SECRETS.list, body),
      );
      setValues({});
      setTotpSecret("");
      props.onDone();
    } catch (cause) {
      setError(cause);
    }
    setBusy(false);
  };

  const canSave =
    !busy &&
    api !== null &&
    (unchangedScope || (scopesReady && selected !== undefined)) &&
    name.trim() !== "" &&
    (kind !== "api_key" || !inject || (!!envVar.trim() && envProblem === null)) &&
    ((editing && !changingKind) || value.trim() !== "");

  return (
    <form
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <DialogHeader>
        <DialogTitle>{editing ? gt`Edit vault item` : gt`Add to vault`}</DialogTitle>
        <DialogDescription>
          {changingKind
            ? gt`Enter a new value to change the item type.`
            : editing
              ? gt`Leave private fields blank to keep their saved values.`
              : gt`Stored with encryption on this computer.`}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <fieldset disabled={busy} className="flex min-w-0 flex-col gap-3.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-sm font-medium">{gt`Type`}</span>
            <Segmented<PacSecretKind>
              label={gt`Credential type`}
              value={kind}
              onChange={(next) => {
                setKind(next);
                setShowValue(false);
                setError(null);
              }}
              options={[
                { value: "login", label: gt`Login` },
                { value: "api_key", label: gt`API key` },
                {
                  value: "note",
                  label: gt({ context: "private note stored in the PAC vault" })`Note`,
                },
              ]}
            />
          </div>

          <label className="flex flex-col gap-1.5">
            <span className="text-sm font-medium">{gt`Name`}</span>
            <Input
              autoFocus={!editing}
              placeholder={
                kind === "login"
                  ? gt`e.g. GitHub or Cloudflare`
                  : kind === "note"
                    ? gt`e.g. Server recovery codes`
                    : // oxlint-disable-next-line t3code/no-untranslated-copy -- example env var name
                      "OPENAI_API_KEY"
              }
              value={name}
              onChange={(event) => handleNameChange(event.target.value)}
            />
          </label>

          {kind === "login" ? (
            <>
              <label className="flex flex-col gap-1.5">
                <span className="text-sm font-medium">{gt`Website URL (optional)`}</span>
                <Input
                  placeholder="https://github.com"
                  value={url}
                  onChange={(event) => setUrl(event.target.value)}
                />
              </label>
              <label className="flex flex-col gap-1.5">
                <span className="text-sm font-medium">{gt`Username or email (optional)`}</span>
                <Input
                  placeholder="you@example.com"
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                />
              </label>
            </>
          ) : null}

          {kind === "note" ? (
            <label className="flex flex-col gap-1.5">
              <span className="text-sm font-medium">{gt`Content`}</span>
              <Textarea
                rows={4}
                placeholder={
                  editing && !changingKind
                    ? gt`Leave empty to keep saved content`
                    : gt`Paste secret text or recovery codes...`
                }
                value={value}
                onChange={(event) => setValue(event.target.value)}
              />
            </label>
          ) : (
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <label className="text-sm font-medium" htmlFor="pac-secret-value">
                  {kind === "login" ? gt`Password` : gt`Key / Token`}
                </label>
                {kind === "login" ? (
                  <button
                    type="button"
                    onClick={() => {
                      setValue(generateStrongPassword(20));
                      setShowValue(true);
                    }}
                    className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                  >
                    <RefreshCwIcon className="size-3" />
                    <T>Generate strong password</T>
                  </button>
                ) : null}
              </div>
              <div className="flex items-center gap-1.5">
                <Input
                  id="pac-secret-value"
                  type={showValue ? "text" : "password"}
                  autoComplete="off"
                  autoFocus={editing}
                  placeholder={editing && !changingKind ? gt`Unchanged` : ""}
                  value={value}
                  onChange={(event) => setValue(event.target.value)}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  aria-label={showValue ? gt`Hide value` : gt`Show value`}
                  onClick={() => setShowValue((v) => !v)}
                >
                  <PacMorphIcon name={showValue ? "hide" : "reveal"} size={14} />
                </Button>
              </div>
            </div>
          )}

          {kind === "login" ? (
            <label className="flex flex-col gap-1.5">
              <span className="text-sm font-medium">{gt`2FA secret (optional)`}</span>
              <Input
                type="password"
                autoComplete="off"
                placeholder={
                  editing && props.secret?.hasTotp
                    ? gt`Saved (leave empty to keep)`
                    : gt`Base32 key or otpauth:// URI`
                }
                value={totpSecret}
                onChange={(event) => setTotpSecret(event.target.value)}
              />
            </label>
          ) : null}

          {kind === "api_key" ? (
            <>
              <div className="flex items-center justify-between gap-3">
                <label htmlFor="pac-vault-inject" className="text-sm font-medium">
                  <T>Inject as an environment variable</T>
                </label>
                <Switch
                  id="pac-vault-inject"
                  size="pac"
                  checked={inject}
                  onCheckedChange={setInject}
                />
              </div>
              {inject && (
                <label className="flex flex-col gap-1.5">
                  <span className="text-sm font-medium">
                    <T>Environment variable name</T>
                  </span>
                  <Input
                    // oxlint-disable-next-line t3code/no-untranslated-copy -- example env var name
                    placeholder="OPENAI_API_KEY"
                    value={envVar}
                    onChange={(event) => {
                      setEnvTouched(true);
                      setEnvVar(event.target.value.toUpperCase().replace(/[^A-Z0-9_]/gu, "_"));
                    }}
                  />
                  {envProblem === "reserved" ? (
                    <span className="text-xs text-destructive">
                      <T>This name is used by the runtime itself.</T>
                    </span>
                  ) : envProblem === "format" ? (
                    <span className="text-xs text-destructive">
                      <T>Use capital letters, digits and underscores (e.g. GITHUB_TOKEN).</T>
                    </span>
                  ) : unchangedScope && props.secret?.envScope ? (
                    <span className="wrap-anywhere text-xs text-muted-foreground">
                      {environmentBinding(envVar.trim(), props.secret.envScope, gt)}
                    </span>
                  ) : (
                    <span className="text-xs text-muted-foreground">
                      <T>
                        New sessions in scope receive the key automatically, without requesting it
                        through MCP.
                      </T>
                    </span>
                  )}
                </label>
              )}
              <label className="flex flex-col gap-1.5">
                <span className="text-sm font-medium">{gt`Service URL (optional)`}</span>
                <Input
                  placeholder="https://platform.openai.com"
                  value={url}
                  onChange={(event) => setUrl(event.target.value)}
                />
              </label>
            </>
          ) : null}

          {kind !== "note" ? (
            <label className="flex flex-col gap-1.5">
              <span className="text-sm font-medium">{gt`Notes (optional)`}</span>
              <Input
                placeholder={
                  editing && props.secret?.hasNotes ? gt`Saved (leave empty to keep)` : ""
                }
                value={notes}
                disabled={removeNotes}
                onChange={(event) => setNotes(event.target.value)}
              />
            </label>
          ) : null}

          {kind !== "note" && props.secret?.hasNotes && !notes.trim() && (
            <label className="flex min-h-9 items-center gap-2 text-sm">
              <Checkbox
                checked={removeNotes}
                onCheckedChange={(checked) => setRemoveNotes(checked === true)}
              />
              <T>Remove saved notes</T>
            </label>
          )}
          <div className="flex min-w-0 flex-col gap-1.5 border-t border-foreground/10 pt-3">
            <label
              htmlFor="pac-vault-scope"
              className="text-sm font-medium"
            >{gt`Available to`}</label>
            <Select<string> value={scope} onValueChange={setScope} disabled={!scopesReady || busy}>
              <SelectTrigger
                id="pac-vault-scope"
                size="pac-settings"
                aria-required
                aria-describedby="pac-vault-scope-hint"
              >
                <SelectValue
                  placeholder={scopes.loading ? gt`Loading…` : gt`Choose who can request this item`}
                >
                  {selected?.label ??
                    (scope === null
                      ? null
                      : unavailable
                        ? gt`Removed scope`
                        : props.secret
                          ? scopeLabel(props.secret.scope, props.secret.scopeLabel, gt)
                          : null)}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="start" alignItemWithTrigger={false}>
                {options.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    <span className="wrap-anywhere">{item.label}</span>
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            <p id="pac-vault-scope-hint" className="text-xs leading-5 text-muted-foreground">
              {unavailable
                ? unchangedScope
                  ? gt`The original scope is unavailable. Saving keeps the existing restriction.`
                  : gt`This scope is unavailable. Choose another one to save.`
                : scope === "all"
                  ? gt`All sessions and BOTS on this computer can request this item. MCP permissions still apply.`
                  : gt`Choose a project or a bot to restrict access. MCP requests follow your tool approval settings.`}
            </p>
            {scopes.error ? (
              <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
                <T>Could not load projects and BOTS.</T>
                <PillButton disabled={scopes.loading} onClick={scopes.reload}>
                  <T>Retry</T>
                </PillButton>
              </div>
            ) : null}
          </div>
          <InlineError error={api === null ? new Error(gt`This computer is offline.`) : error} />
        </fieldset>
      </DialogPanel>
      <DialogFooter>
        <DialogClose disabled={busy} render={<Button type="button" variant="outline" />}>
          <T>Cancel</T>
        </DialogClose>
        <Button type="submit" disabled={!canSave}>
          {busy ? <Spinner size="sm" /> : null}
          <T>Save</T>
        </Button>
      </DialogFooter>
    </form>
  );
}
