import { appUsage } from "../analytics";
import { useAtomValue } from "@effect/atom-react";
import { AuthTerminalOperateScope, type EnvironmentId } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { ExternalLinkIcon } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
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
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";

import { availableServerName } from "../settings/connectorStatus.logic";
import { RemoteServerDialog } from "../settings/ConnectorsPage";
import { ExtensionIcon } from "../settings/ExtensionIcon";
import { HARNESS_SOURCE_NAMES } from "../settings/harnessCapabilities.logic";
import { CopyPillButton, Segmented } from "../settings/ui";
import { usePacCompact } from "../shell/pacPhone";
import { usePacComputer } from "../usePacApi";
import {
  connectionState,
  detected,
  type CuratedExtension,
  type Repository,
} from "./extensionCatalog.logic";
import {
  installedPlugin,
  installedTarget,
  pluginDescription,
  type NativePlugin,
  type PluginTarget,
} from "./nativePlugins.logic";
import type { AiosInventory } from "./useAiosInventory";
import { useOpenMemoryView } from "./useMemoryNav";

const InstallTerminal = lazy(async () => ({
  default: (await import("~/components/onboarding/WelcomePage")).AgentInstallTerminal,
}));

type Service = Extract<CuratedExtension, { kind: "mcp" }>;
type Destination = "pac" | "cursor" | PluginTarget["host"];
type Server = { name: string; url: string };

export function NativePluginDialog(props: {
  readonly plugin: NativePlugin;
  readonly service: Service | undefined;
  readonly preferService: boolean;
  readonly preferredHost: PluginTarget["host"] | undefined;
  readonly inventory: AiosInventory;
  readonly onConnect: (service: Service) => void;
  readonly onBrowse: (repo: Repository) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const compact = usePacCompact();
  const m = useMessages();
  const open = useOpenMemoryView();
  const { computer } = usePacComputer();
  const { plugin, service, inventory, onClose } = props;
  const existing = installedPlugin(plugin, inventory.plugins.data?.plugins);
  const status = service
    ? detected(service, inventory)
    : plugin.server
      ? connectionState(plugin.server.name, plugin.server.url, inventory)
      : undefined;
  const configured = status && status !== "matched";
  const stateLabel =
    status === "off"
      ? gt`Off`
      : status === "attention"
        ? gt`Needs attention`
        : status === "connected"
          ? gt`Connected`
          : gt`Configured`;
  const skills = service || plugin.server ? undefined : plugin.skills;
  // Many packages come from the Cursor directory and only Grok can load them as
  // a whole. Don't send people there unless they asked for it or have no other choice.
  const [destination, select] = useState<Destination>(
    (props.preferredHost === "grok" && plugin.grokPage ? "grok" : undefined) ??
      plugin.targets.find((entry) => entry.host === props.preferredHost)?.host ??
      (props.preferService && (service || (plugin.server && (!existing || configured)))
        ? "pac"
        : (existing?.source ??
          (skills ? "pac" : undefined) ??
          plugin.targets.find((entry) => entry.host !== "grok")?.host ??
          (service || plugin.server ? "pac" : undefined) ??
          plugin.targets[0]?.host ??
          (plugin.cursorPage ? "cursor" : "grok"))),
  );
  const [setup, setSetup] = useState<Server>();
  const target = plugin.targets.find((entry) => entry.host === destination);
  const title = service?.title ?? plugin.title;
  const added = () => {
    inventory.servers.reload();
    onClose();
  };
  if (setup)
    return (
      <RemoteServerDialog
        server={{
          ...setup,
          name: availableServerName(setup.name, inventory.servers.data?.servers ?? []),
        }}
        title={title}
        onClose={onClose}
        onAdded={added}
      />
    );
  const choices: { value: Destination; label: string }[] = plugin.targets.map(({ host }) => ({
    value: host,
    label: HARNESS_SOURCE_NAMES[host],
  }));
  if (plugin.grokPage && !plugin.targets.some(({ host }) => host === "grok"))
    choices.push({ value: "grok", label: HARNESS_SOURCE_NAMES.grok });
  if (service || plugin.server || skills) choices.unshift({ value: "pac", label: "PAC" });
  if (plugin.cursorPage) choices.push({ value: "cursor", label: "Cursor" });
  const external = destination === "cursor";
  const url =
    external && plugin.cursorPage
      ? plugin.cursorPage
      : (target?.url ??
        (destination === "grok" ? plugin.grokPage : undefined) ??
        service?.url ??
        plugin.server?.docs ??
        (skills && "https://github.com/" + skills.title) ??
        plugin.url);
  const source = new URL(url);
  const typeLabel = destination !== "pac" ? "Plugin" : skills ? "Skill" : "MCP";
  const grokCli = "Grok CLI";
  const description = service?.description ?? pluginDescription(plugin, m);
  const addToGrok = plugin.grokPage && destination === "grok" && (
    <a
      data-aios-grok=""
      href={plugin.grokPage}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1 rounded-full bg-foreground px-3.5 py-2 text-pac-sm font-medium text-background hover:bg-foreground/90"
    >
      {gt`Add to Grok Bot`}
      <ExternalLinkIcon className="size-3" />
    </a>
  );
  const instructions = (
    <>

      <a
        data-aios-origin=""
        href={url}
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center gap-1 text-pac-sm text-muted-foreground wrap-anywhere hover:text-foreground"
      >

        <span className="min-w-0 wrap-anywhere">
          {target && target.directory + " · "}
          {source.hostname === "github.com"
            ? source.pathname.split("/").slice(1, 3).join("/")
            : source.hostname}
        </span>
        {((
          <ExternalLinkIcon className="size-3 shrink-0" />
        ))}
      </a>

      {target && computer && (
        <PluginInstall
          key={target.host}
          id={computer.environmentId}
          target={target}
          inventory={inventory}
        />
      )}
    </>
  );
  return (
    <Dialog open onOpenChange={(value) => !value && onClose()}>
      <DialogPopup
        data-pac-task-dialog=""
        data-aios-task={(undefined)}
        className="max-w-lg"
      >
        <DialogHeader>
          <div data-aios-repository="" className="flex min-w-0 items-center gap-3 pr-6">
            <ExtensionIcon
              kind={destination === "pac" && !skills ? "mcp" : "plugin"}
              id={plugin.name}
              size="lg"
            />
            <div className="min-w-0">
              <DialogTitle className="wrap-anywhere">{title}</DialogTitle>
              <DialogDescription>
                {typeLabel} · {description}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>
        <DialogPanel>
          <div data-aios-targets="" className="flex flex-col items-start gap-3">
            <div className="flex w-full flex-wrap items-center justify-between gap-2">

              {choices.length > 1 && (
                <Segmented
                  label={gt`Install in`}
                  value={destination}
                  options={choices}
                  onChange={select}
                />
              )}
              {(addToGrok)}
            </div>
            {external ? (
              <a
                href={url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 text-sm font-medium hover:underline"
              >
                {gt`Open in Cursor`}
                <ExternalLinkIcon className="size-3.5" />
              </a>
            ) : (target) && target.host === "grok" && plugin.grokPage ? (
              <details key={target.host} className="w-full">
                <summary className="cursor-pointer text-pac-sm text-muted-foreground hover:text-foreground">
                  {grokCli}
                </summary>
                <div className="mt-3 flex flex-col items-start gap-3">{instructions}</div>
              </details>
            ) : (
              instructions
            )}
            {destination === "pac" &&
              (service ? (
                <p className="text-sm">
                  {configured ? stateLabel : gt`Review the tools before connecting.`}
                </p>
              ) : skills ? (
                <p className="text-sm">{gt`Browse skills in the repository and choose the folder you need.`}</p>
              ) : (
                <div className="text-sm wrap-anywhere">
                  {configured && <span className="block">{stateLabel}</span>}
                  {plugin.name === "shopify" && (
                    <span className="block">{gt`The PAC connection supports setting up a new Shopify store.`}</span>
                  )}
                  {plugin.server?.name === "microsoft-365" && (
                    <span className="block">{gt`Requires a Microsoft 365 work or school account with Work IQ access.`}</span>
                  )}
                  {plugin.server?.url ||
                    gt`Paste the server URL from your ${{ name: plugin.server?.setupName ?? title }} settings.`}
                </div>
              ))}
          </div>
        </DialogPanel>
        {destination === "pac" && (
          <DialogFooter>
            {skills ? (
              <Button onClick={() => props.onBrowse(skills)}>{gt`Browse skills`}</Button>
            ) : configured ? (
              <Button onClick={() => open("connectors")}>{gt`Manage`}</Button>
            ) : (
              <Button
                onClick={() => (service ? props.onConnect(service) : setSetup(plugin.server))}
              >{gt`Connect`}</Button>
            )}
          </DialogFooter>
        )}
      </DialogPopup>
    </Dialog>
  );
}

function PluginInstall({
  target,
  inventory,
  id,
}: {
  id: EnvironmentId;
  target: PluginTarget;
  inventory: AiosInventory;
}) {
  const gt = useGT();
  const compact = usePacCompact();
  const open = useOpenMemoryView();
  const [trusted, setTrusted] = useState(false);
  const [marketplace, setMarketplace] = useState<"chatgpt" | "api">("chatgpt");
  const [terminal, setTerminal] = useState(false);
  const config = useAtomValue(serverEnvironment.configValueAtom(id));
  const providers = useAtomValue(serverEnvironment.providersValueAtom(id));
  const allowed = useEnvironmentScope(id, AuthTerminalOperateScope);
  const provider = providers?.find(
    (entry) =>
      entry.driver === (target.host === "claude" ? "claudeAgent" : target.host) &&
      entry.installed &&
      entry.enabled,
  );
  const name = HARNESS_SOURCE_NAMES[target.host];
  const reload = inventory.plugins.reload;
  const installed = installedTarget(target.name, target.host, inventory.plugins.data?.plugins);
  const command = marketplace === "api" && target.apiCommand ? target.apiCommand : target.command;
  const canRun = target.host !== "grok" || trusted;
  const session =
    id && config && provider && allowed && canRun
      ? {
          environmentId: id,
          driver: provider.driver,
          providerInstanceId: provider.instanceId,
          agent: name,
          cwd: config.cwd,
          command,
          keybindings: config.keybindings,
        }
      : null;
  if (session && terminal)
    return (
      <div className="w-full">
        <Suspense fallback={<Spinner size="sm" />}>
          <InstallTerminal
            session={session}
            onCommandFinished={reload}
            onClose={() => {
              setTerminal(false);
              reload();
            }}
          />
        </Suspense>
      </div>
    );
  if (installed) {
    // The directory supplies the verified ID. Never construct commands from arbitrary host data.
    const enable =
      installed.enabled || target.host === "codex"
        ? undefined
        : target.host + " plugin enable " + installed.id;
    return (
      <div className="flex w-full flex-wrap items-center justify-between gap-2 text-sm">
        <span>
          {name} · {installed.enabled ? gt`Installed` : gt`Off`}
        </span>
        <Button onClick={() => open("plugins")}>{gt`Manage`}</Button>
        {enable && (
          <div className="flex w-full items-center justify-between gap-2">
            <code className="select-text wrap-anywhere">{enable}</code>
            <CopyPillButton text={enable} label={gt`Copy command`} />
          </div>
        )}
      </div>
    );
  }
  const guidance = (
    <p
      data-aios-command-note=""
      className="text-sm"
    >{gt`Review the source, then run this command on a computer with ${{ name }} installed.`}</p>
  );
  return (
    <>
      {(guidance)}
      {target.host === "codex" &&
        (target.apiCommand ? (
          <>

            <Segmented
              label={gt`Sign in`}
              value={marketplace}
              options={[
                { value: "chatgpt", label: "ChatGPT" },
                { value: "api", label: gt`API key` },
              ]}
              onChange={setMarketplace}
            />
          </>
        ) : (
          <span className="text-pac-sm text-muted-foreground">{gt`Sign in with ChatGPT`}</span>
        ))}

      {target.host === "grok" && (
        <label data-aios-trust="" className="flex items-start gap-2 text-sm">
          <Checkbox checked={trusted} onCheckedChange={(value) => setTrusted(value === true)} />
          {gt`I trust this source to run code and tools on my computer.`}
        </label>
      )}
      {canRun && (
        <>
          <code className="block w-full select-text rounded-lg bg-muted p-3 text-pac-sm wrap-anywhere">
            {command}
          </code>
          <div
            data-aios-command-actions=""
            className="flex w-full flex-wrap items-center justify-end gap-2"
          >
            <CopyPillButton text={command} label={gt`Copy command`} />
            {session && (
              <Button
                onClick={() => {
                  appUsage(id).action("plugin_install_terminal_opened");
                  setTerminal(true);
                }}
              >

                {gt`Open terminal`}
              </Button>
            )}
          </div>
        </>
      )}
    </>
  );
}
