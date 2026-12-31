/**
 * 用户自己加的能力: the MCP servers and skills added straight into a Harness (claude mcp add,
 * ~/.codex/config.toml, ~/.claude/skills, a Claude plugin, ...), listed under 连接器 and 技能 next
 * to what Pac installed. User skill folders can be explicitly moved to AIOS.
 */
import type { PacHarnessOrigin } from "@t3tools/pac-contracts";
import { T, useGT } from "gt-react";
import { ExtensionIcon } from "./ExtensionIcon";
import { type ReactNode, useState } from "react";
import { PacMorphIcon } from "~/pac/PacMorphIcon";

import { usePacApi } from "../usePacApi";
import { isPacApiError } from "../api";
import {
  HARNESS_SOURCE_NAMES,
  harnessEntriesToShow,
  harnessEntryOff,
  harnessSources,
} from "./harnessCapabilities.logic";
import { InlineError, MiniBadge, PillButton, SettingsBlock, SettingsNote } from "./ui";
import { useHarnessEntries } from "./useHarnessEntries";

const FOLDED_ROWS = 8;

interface Row {
  readonly key: string;
  readonly name: string;
  readonly detail?: string;
  readonly origins: ReadonlyArray<PacHarnessOrigin>;
}

function HarnessRows(props: {
  readonly title: string;
  readonly kind: "mcp" | "skill";
  readonly rows: ReadonlyArray<Row>;
  readonly error: unknown;
  readonly renderAction?: (row: Row, origin: PacHarnessOrigin) => ReactNode;
  readonly pending?: boolean;
  readonly emptyText: ReactNode;
  readonly loaded: boolean;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  // A runtime from before this list answers 404: say nothing rather than show an error.
  if (isPacApiError(props.error) && props.error.status === 404) return null;
  const shown = expanded ? props.rows : props.rows.slice(0, FOLDED_ROWS);
  const scopeText = (origin: PacHarnessOrigin) =>
    origin.scope === "plugin"
      ? gt`Plugin ${{ name: origin.plugin ?? "" }}`
      : origin.scope === "project"
        ? gt`Only in ${{ folder: origin.project ?? "" }}`
        : gt`Every project`;
  return (
    <SettingsBlock title={`${props.title} · ${props.rows.length}`}>
      <SettingsNote>
        {props.pending ? (
          <T>
            These local skills stay in their original folders until you review and share them with
            AIOS.
          </T>
        ) : (
          <T>
            Added directly in an Agent's own settings (for example with claude mcp add or in a
            skills folder), not through PAC. Agents can use them; change or remove them in that
            Agent.
          </T>
        )}
      </SettingsNote>
      {shown.map((row) => {
        const off = harnessEntryOff(row);
        return (
          <div key={row.key} data-pac-settings-row="" className="border-b border-foreground/6">
            <button
              type="button"
              aria-expanded={open === row.key}
              onClick={() => setOpen(open === row.key ? null : row.key)}
              className="flex min-h-11 w-full flex-wrap items-center gap-3 rounded-lg py-3 text-left focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <ExtensionIcon kind={props.kind} id={row.name} size="row" />
              <span className="flex min-w-[min(100%,8rem)] flex-1 flex-col gap-0.5">
                <span className="text-sm font-semibold leading-5.5 text-foreground">
                  {row.name}
                </span>
                {row.detail ? (
                  <span className="line-clamp-2 break-all text-sm leading-5.5 text-muted-foreground">
                    {row.detail}
                  </span>
                ) : null}
              </span>
              <span className="flex max-w-full flex-wrap items-center justify-end gap-1">
                {harnessSources(row).map((source) => (
                  <MiniBadge key={source}>{HARNESS_SOURCE_NAMES[source]}</MiniBadge>
                ))}
                {off ? <MiniBadge tone="warn">{gt`Off`}</MiniBadge> : null}
              </span>
            </button>
            {open === row.key ? (
              <ul className="flex flex-col gap-2 pb-3 @sm:pl-12 text-sm leading-5.5 text-muted-foreground">
                {row.origins.map((origin) => (
                  <li
                    key={`${origin.source}:${origin.scope}:${origin.project ?? ""}:${origin.file}`}
                    className="flex flex-col"
                  >
                    <span className="text-foreground/80">
                      {HARNESS_SOURCE_NAMES[origin.source]} · {scopeText(origin)}
                      {origin.disabled ? ` · ${gt`Off`}` : ""}
                    </span>
                    <span className="break-all font-mono">{origin.file}</span>
                    {props.renderAction?.(row, origin)}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        );
      })}
      {props.loaded && props.rows.length === 0 ? (
        <p className="py-3 text-sm leading-5.5 text-muted-foreground">{props.emptyText}</p>
      ) : null}
      {props.rows.length > FOLDED_ROWS ? (
        <div className="pt-3">
          <PillButton tone="ghost" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            {expanded ? <T>Show fewer</T> : gt`Show all ${{ count: props.rows.length }}`}
            <PacMorphIcon name={expanded ? "down" : "right"} />
          </PillButton>
        </div>
      ) : null}
      <InlineError error={props.error} />
    </SettingsBlock>
  );
}

/** 连接器: MCP servers the Harnesses were given outside Pac. */
export function HarnessMcpServers(props: {
  readonly pacNames: ReadonlySet<string>;
  readonly query: string;
}) {
  const gt = useGT();
  const report = useHarnessEntries("mcp");
  const servers = harnessEntriesToShow(report.entries ?? [], props.pacNames, {
    query: props.query,
  });
  if (report.entries && servers.length === 0 && props.query.trim().length > 0) return null;
  return (
    <HarnessRows
      title={gt({ context: "MCP servers or skills added outside Pac" })`Added in Agents`}
      kind="mcp"
      loaded={report.entries !== undefined}
      error={report.error}
      emptyText={<T>No MCP servers were added directly in an Agent on this computer.</T>}
      rows={servers.map((server) => ({
        key: server.name,
        name: server.name,
        ...(server.detail ? { detail: server.detail } : {}),
        origins: server.origins,
      }))}
    />
  );
}

function PublishSkill({
  name,
  origin,
  done,
}: {
  name: string;
  origin: PacHarnessOrigin;
  done: () => void;
}) {
  const api = usePacApi();
  const [review, setReview] = useState<{ revision: string; entries: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const identity = { source: origin.source, name, file: origin.file };
  if (!review)
    return (
      <div>
        <PillButton
          disabled={busy || !api}
          onClick={async () => {
            if (!api) return;
            setError(null);
            setBusy(true);
            try {
              const result = await api.post<{ revision: string; entries: number }>(
                "/pac/memory/skills/registry",
                { action: "review", ...identity },
              );
              setReview(result);
            } catch (cause) {
              setError(cause);
            } finally {
              setBusy(false);
            }
          }}
        >
          <T>Share with AIOS</T>
        </PillButton>
        <InlineError error={error} />
      </div>
    );
  return (
    <div className="flex flex-col gap-2">
      <p>
        <T>
          All Agents and Bots on this computer will have access to this folder, including scripts.
          Check for private data first. AIOS will move the folder and leave a link here.
        </T>
      </p>
      <div className="flex gap-2">
        <PillButton
          disabled={busy || !api}
          onClick={async () => {
            if (!api) return;
            setBusy(true);
            try {
              await api.post("/pac/memory/skills/registry", {
                action: "publish",
                ...identity,
                revision: review.revision,
              });
              done();
            } catch (cause) {
              setReview(null);
              setError(cause);
            } finally {
              setBusy(false);
            }
          }}
        >
          <T>Move and share</T>
        </PillButton>
        <PillButton tone="ghost" disabled={busy} onClick={() => setReview(null)}>
          <T>Cancel</T>
        </PillButton>
      </div>
      <InlineError error={error} />
    </div>
  );
}

/** 技能: skills the Harnesses can load that were put there outside Pac. */
export function HarnessSkills(props: {
  readonly pacNames: ReadonlySet<string>;
  readonly state: "all" | "enabled" | "disabled";
  readonly onPublished?: (() => void) | undefined;
}) {
  const gt = useGT();
  const report = useHarnessEntries("skill");
  const all = harnessEntriesToShow(report.entries ?? [], props.pacNames, {
    state: props.state,
  });
  const candidate = (origin: PacHarnessOrigin) =>
    !!props.onPublished && origin.scope === "user" && !origin.disabled && !origin.project;
  const pending = all.flatMap((skill) =>
    skill.origins.filter(candidate).map((origin) => ({
      key: JSON.stringify([origin.source, origin.file]),
      name: skill.name,
      origins: [origin],
      detail: origin.file,
    })),
  );
  const skills = all
    .map((skill) => ({ ...skill, origins: skill.origins.filter((o) => !candidate(o)) }))
    .filter((skill) => skill.origins.length);
  return (
    <>
      {props.onPublished && props.state !== "disabled" ? (
        <HarnessRows
          pending
          title={gt`Local skills awaiting review`}
          kind="skill"
          rows={pending}
          error={report.error}
          loaded={report.entries !== undefined}
          emptyText={<T>No local skills awaiting review.</T>}
          renderAction={(row, origin) =>
            candidate(origin) ? (
              <PublishSkill
                name={row.name}
                origin={origin}
                done={() => {
                  report.reload();
                  props.onPublished?.();
                }}
              />
            ) : null
          }
        />
      ) : null}
      {skills.length || !props.onPublished ? (
        <HarnessRows
          title={gt({ context: "MCP servers or skills added outside Pac" })`Added in Agents`}
          kind="skill"
          loaded={report.entries !== undefined}
          error={report.error}
          emptyText={<T>No skills were added directly in an Agent on this computer.</T>}
          rows={skills.map((skill) => ({
            key: skill.name,
            name: skill.name,
            ...(skill.description ? { detail: skill.description } : {}),
            origins: skill.origins,
          }))}
        />
      ) : null}
    </>
  );
}
