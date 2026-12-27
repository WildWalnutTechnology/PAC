import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ExtensionIcon } from "../settings/ExtensionIcon";
import { PuzzleIcon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";

import { Input } from "~/components/ui/input";
import { isPacApiError } from "../api";
import { PacColumnSkeleton } from "../PacSkeletons";
import { pacPagePath } from "../pages.logic";
import { usePacCompact } from "../shell/pacPhone";
import { HARNESS_SOURCE_NAMES } from "../settings/harnessCapabilities.logic";
import {
  CopyPillButton,
  InlineError,
  MiniBadge,
  PillButton,
  ScopeTag,
  SettingsBlock,
  SettingsLine,
  SettingsNote,
  SettingsPageBody,
} from "../settings/ui";
import { usePacComputer } from "../usePacApi";
import { PhoneAiosSearch, PhoneMemoryChrome } from "./PhoneMemoryChrome";
import type { AiosInventory } from "./useAiosInventory";

const hosts = ["codex", "grok", "claude"] as const;

function PluginUpgrade() {
  const gt = useGT();
  const navigate = useNavigate();
  return (
    <section data-aios-legacy="">
      <PuzzleIcon size={72} strokeWidth={1.2} />
      <h2>{gt`Update ACO to see the plugins installed on this computer.`}</h2>
      <button
        type="button"
        onClick={() => void navigate({ to: pacPagePath("settings", "updates") })}
      >{gt`Software update`}</button>
    </section>
  );
}

function PluginCommand({ source }: { source: (typeof hosts)[number] }) {
  const gt = useGT();
  const command = source === "claude" ? "/plugin" : "/plugins";
  return <CopyPillButton compact text={command} label={command} ariaLabel={gt`Copy command`} />;
}

export function PluginsPage({ report }: { readonly report: AiosInventory["plugins"] }) {
  const gt = useGT();
  const compact = usePacCompact();
  const { computer } = usePacComputer();
  const [query, setQuery] = useState("");
  const term = query.toLowerCase().trim();
  const plugins = report.data?.plugins.filter((plugin) =>
    [plugin.id, plugin.name, HARNESS_SOURCE_NAMES[plugin.source]].some((name) =>
      name.toLowerCase().includes(term),
    ),
  );
  const unsupported = isPacApiError(report.error) && report.error.status === 404;
  const status = (
    <>
      {unsupported ? (
        <SettingsNote
          boxed
        >{gt`Update ACO to see the plugins installed on this computer.`}</SettingsNote>
      ) : (
        <InlineError error={report.error} />
      )}
      {report.loading && !report.data ? <PacColumnSkeleton /> : null}
    </>
  );
  const hint = gt`Manage plugins in Codex or Grok with /plugins or in Claude Code with /plugin, then refresh this list.`;
  const empty = term ? gt`No matching plugins` : gt`No plugins detected on this computer.`;
  if (compact)
    return (
      <PhoneMemoryChrome
        page="plugins"
        title={gt`Manage plugins`}
        standalone
        actions={
          <button
            type="button"
            data-pac-phone-circle=""
            aria-label={gt`Refresh`}
            disabled={report.loading}
            onClick={report.reload}
          >
            <RefreshCwIcon size={20} strokeWidth={1.7} />
          </button>
        }
      >
        {unsupported ? <PluginUpgrade /> : status}
        {!unsupported && plugins && (
          <>
            <PhoneAiosSearch label={gt`Search plugins`} value={query} onChange={setQuery} />
            {hosts.map((source) => {
              const group = plugins.filter((plugin) => plugin.source === source);
              if (!group.length) return null;
              return (
                <section key={source} data-aios-host="">
                  <header>
                    <h2>{HARNESS_SOURCE_NAMES[source]}</h2>
                    <PluginCommand source={source} />
                  </header>
                  {group.map((plugin) => (
                    <article key={plugin.id}>
                      <ExtensionIcon kind="plugin" id={plugin.id} size="lg" />
                      <div className="min-w-0 wrap-anywhere">
                        <h3>{plugin.name}</h3>
                        <p>{[plugin.id, plugin.version].filter(Boolean).join(" · ")}</p>
                        <p data-enabled={plugin.enabled}>
                          {[
                            plugin.projectOnly && gt`Project only`,
                            plugin.enabled ? gt`On` : gt`Off`,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </p>
                      </div>
                    </article>
                  ))}
                </section>
              );
            })}
            <p data-aios-caption="">{plugins.length ? hint : empty}</p>
          </>
        )}
      </PhoneMemoryChrome>
    );
  return (
    <SettingsPageBody
      title={gt`Plugins`}
      tag={<ScopeTag scope="computer" computer={computer} />}
      actions={
        <PillButton disabled={report.loading} onClick={report.reload}>
          <RefreshCwIcon />
          {gt`Refresh`}
        </PillButton>
      }
    >
      {status}
      {plugins ? (
        <>
          <Input
            type="search"
            aria-label={gt`Search plugins`}
            placeholder={gt`Search plugins`}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {plugins.length === 0 ? <SettingsNote boxed>{empty}</SettingsNote> : null}
          {hosts.map((source) => {
            const group = plugins.filter((plugin) => plugin.source === source);
            if (!group.length) return null;
            return (
              <SettingsBlock
                key={source}
                title={HARNESS_SOURCE_NAMES[source]}
                action={<PluginCommand source={source} />}
              >
                {group.map((plugin) => (
                  <SettingsLine
                    key={plugin.id}
                    leading={<ExtensionIcon kind="plugin" id={plugin.id} size="row" />}
                    title={plugin.name}
                    description={[plugin.id, plugin.version].filter(Boolean).join(" · ")}
                    control={
                      <>
                        {plugin.projectOnly ? <MiniBadge>{gt`Project only`}</MiniBadge> : null}
                        <MiniBadge tone={plugin.enabled ? "ok" : "default"}>
                          {plugin.enabled ? gt`On` : gt`Off`}
                        </MiniBadge>
                      </>
                    }
                  />
                ))}
              </SettingsBlock>
            );
          })}
          {plugins.length > 0 ? <SettingsNote>{hint}</SettingsNote> : null}
        </>
      ) : null}
    </SettingsPageBody>
  );
}
