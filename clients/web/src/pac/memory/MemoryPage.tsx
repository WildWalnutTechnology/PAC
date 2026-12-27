import { trackSubmission } from "../submissionAnalytics";
import { INSTRUCTIONS_MAX, MEMORY_API, type GlobalInstructions } from "@t3tools/pac-contracts";
import { T, useGT } from "gt-react";
import { ArrowLeftIcon, BookOpenTextIcon, PencilIcon } from "lucide-react";
import { useState, useRef, type Ref } from "react";

import { Spinner } from "~/components/ui/spinner";

import { PacCardSkeleton, PacColumnSkeleton } from "../PacSkeletons";
import { pageModule, PageSlot } from "../pageModule";
import { usePacAccount } from "../shell/accountBridge";
import { PacComputerGate, PacPageFrame } from "../PacPageFrame";
import type { PacPageProps } from "../pages";
import { PAC_NAVIGATION_REUSE_MS } from "../cache/pacCache";
import { usePacApi, usePacComputer, usePacResource } from "../usePacApi";
import { PacSettingsSectionView } from "../settings";
import { InlineError, PillButton, ScopeTag } from "../settings/ui";
import { MemoryPalace } from "./MemoryPalace";
import { ExtensionOverview, InstalledNav, useInstalled } from "./InstalledExtensions";
import { usePacCompact, usePaperTouch } from "../shell/pacPhone";
import { PhoneAbilities } from "./PhoneAbilities";
import { PhoneMemoryChrome } from "./PhoneMemoryChrome";

import { MemoryShell } from "./MemoryShell";
import { aiosSection, resolveMemoryView, type MemoryView } from "./memoryNav.logic";
import { useAiosInventory, type AiosInventory } from "./useAiosInventory";
import { useOpenMemoryView } from "./useMemoryNav";
import { ToolActivity } from "./ToolActivity";
import { PluginsPage } from "./PluginsPage";

const discover = pageModule<{ inventory: AiosInventory; initialKind: string }>(
  () => import("./ExtensionCatalog"),
);

export function MemoryPage(props: PacPageProps) {
  const account = usePacAccount();
  const { computer } = usePacComputer();
  // Discard any open install confirmation, memory selection or instruction draft on a switch.
  return (
    <PacPageFrame>
      <PacComputerGate>
        {() => (
          <AiosWorkspace
            key={JSON.stringify([account?.id, computer?.environmentId])}
            subpath={props.subpath}
          />
        )}
      </PacComputerGate>
    </PacPageFrame>
  );
}

function AiosWorkspace({ subpath }: { readonly subpath: string }) {
  const touch = usePaperTouch();
  const compact = usePacCompact();
  const requested = resolveMemoryView(subpath);
  const view =
    touch && ((!compact && requested === "activity") || !subpath) ? "extensions" : requested;
  const rest = subpath.split("/").filter(Boolean).slice(1).join("/");
  if (compact && view === "instructions") return <PhoneInstructions />;
  if (aiosSection(view) === "library")
    return (
      <MemoryPalace
        key={rest}
        documents
        startInSettings={rest === "settings"}
        timelineOnly={rest === "timeline"}
        graphOnly={compact && rest === "graph"}
        instructions={view === "instructions" ? <InstructionsView /> : null}
      />
    );
  return <Abilities view={view} rest={rest} />;
}
function Abilities({ view, rest }: { view: MemoryView; rest: string }) {
  const gt = useGT();
  const compact = usePacCompact();
  const inventory = useAiosInventory();
  const installed = useInstalled(inventory);
  // Preserve bookmarked filters without putting transport types back in the navigation.
  const category =
    view === "extensions" && (rest === "mcp" || rest === "skill" || rest === "cli")
      ? rest
      : undefined;
  const heading =
    view === "discover" ? gt`Marketplace` : view === "activity" ? gt`Activity` : gt`Plugins`;
  if (compact)
    return (
      <PhoneAbilities view={view} rest={rest} installed={installed}>
        {view === "extensions" ? (
          <ExtensionOverview key={rest} category={category} installed={installed} />
        ) : (
          <MemoryViewBody view={view} rest={rest} inventory={inventory} />
        )}
      </PhoneAbilities>
    );
  return (
    <MemoryShell
      title={
        <>
          {gt`Capabilities`}　/　
          <span className="text-foreground">{heading}</span>
        </>
      }
      sidebar={<InstalledNav count={installed.entries.length} view={view} />}
    >
      {view === "extensions" ? (
        <ExtensionOverview key={rest} category={category} installed={installed} />
      ) : (
        <MemoryViewBody view={view} rest={rest} inventory={inventory} />
      )}
    </MemoryShell>
  );
}
function MemoryViewBody(props: {
  readonly view: MemoryView;
  readonly rest: string;
  readonly inventory: AiosInventory;
}) {
  switch (props.view) {
    case "activity":
      return <ToolActivity />;
    case "discover":
      return (
        <PageSlot
          key={props.rest}
          page={discover}
          props={{ inventory: props.inventory, initialKind: props.rest }}
          fallback={<PacCardSkeleton />}
        />
      );
    case "skills":
      return <PacSettingsSectionView section="skills" rest={props.rest} />;
    case "connectors":
      return <PacSettingsSectionView section="connectors" rest={props.rest} />;
    case "cli":
      return <PacSettingsSectionView section="cli-tools" rest={props.rest} />;
    case "plugins":
      return <PluginsPage report={props.inventory.plugins} />;
  }
}

function PhoneInstructions() {
  const gt = useGT();
  const { computer } = usePacComputer();
  const editor = useRef<HTMLTextAreaElement>(null);
  const open = useOpenMemoryView();
  return (
    <PhoneMemoryChrome
      page="instructions"
      title={gt`Global instructions`}
      standalone
      back={() => open("library")}
      actions={
        <button
          type="button"
          data-pac-phone-circle=""
          aria-label={gt`Edit`}
          onClick={() => editor.current?.focus()}
        >
          <PencilIcon size={20} />
        </button>
      }
    >
      <div data-aios-instructions="">
        <p className="truncate text-muted-foreground">
          {computer?.label} · {gt`Applies to all assistants`}
        </p>
        <InstructionsBlock editor={editor} />
      </div>
    </PhoneMemoryChrome>
  );
}

function InstructionsView() {
  const open = useOpenMemoryView();
  const gt = useGT();
  const { computer } = usePacComputer();
  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <main className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
        <div className="mx-auto w-full max-w-3xl px-6 py-8">
          <div className="mb-6">
            <PillButton
              tone="ghost"
              className="mb-3 px-2 text-muted-foreground"
              onClick={() => open("library")}
            >
              <ArrowLeftIcon />
              {gt`Memory library`}
            </PillButton>
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-2xl font-semibold leading-8 tracking-pac-heading text-foreground">
                {gt`Global instructions`}
              </h1>
              <ScopeTag scope="computer" computer={computer} />
            </div>
            <p className="mt-1 text-sm leading-5.5 text-muted-foreground">
              {gt`What every Agent on this computer always keeps in mind.`}
            </p>
          </div>
          <InstructionsBlock />
        </div>
      </main>
    </div>
  );
}

function InstructionsBlock({ editor }: { editor?: Ref<HTMLTextAreaElement> }) {
  const gt = useGT();
  const api = usePacApi();
  const instructions = usePacResource<GlobalInstructions>(MEMORY_API.instructions, {
    reuseMs: PAC_NAVIGATION_REUSE_MS,
  });
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const saved = instructions.data?.content ?? "";
  const text = draft ?? saved;
  const dirty = draft !== null && draft !== saved;
  const starters = [
    gt`Answer in Chinese.`,
    gt`Explain the plan before changing code.`,
    gt`Ask before deleting data or making external changes.`,
  ];
  const appendStarter = (line: string) => {
    const current = text.trim();
    const next = current ? `${current}\n${line}` : line;
    setDraft(next.slice(0, INSTRUCTIONS_MAX));
  };
  const save = async () => {
    if (api === null) return;
    setBusy(true);
    setError(null);
    try {
      await trackSubmission(api, "instructions_save", () =>
        api.put(MEMORY_API.instructions, { content: text }),
      );
      setDraft(null);
      instructions.reload();
    } catch (cause) {
      setError(cause);
    }
    setBusy(false);
  };
  if (instructions.loading && instructions.data === undefined && !instructions.error)
    return <PacColumnSkeleton />;
  return (
    <section className="overflow-hidden rounded-pac-card border border-foreground/10 bg-card shadow-sm">
      <div className="flex items-start gap-3 border-b border-foreground/6 px-5 py-4">
        <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-pac-running-blue/10 text-pac-running-blue">
          <BookOpenTextIcon className="size-4" />
        </span>
        <div>
          <h3 className="text-sm font-semibold leading-5 text-foreground">
            {gt`Always-on context`}
          </h3>
          <p className="mt-0.5 text-xs leading-5 text-muted-foreground">
            <T>For every Agent on this computer (Claude Code and Codex instruction files)</T>
          </p>
        </div>
      </div>
      <div className="p-5">
        <div className="rounded-xl border border-foreground/10 bg-background transition-colors focus-within:border-pac-focus/60 focus-within:ring-2 focus-within:ring-inset focus-within:ring-pac-focus/10">
          <textarea
            aria-label={gt`Global instructions`}
            ref={editor}
            value={text}
            maxLength={INSTRUCTIONS_MAX}
            rows={12}
            disabled={!instructions.data}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={gt`e.g. Answer in Chinese. Explain the plan before changing code. Ask before paying or deleting data.`}
            className="min-h-64 w-full resize-y rounded-xl bg-transparent p-4 text-sm leading-6 text-foreground outline-none placeholder:text-muted-foreground/60 dark:placeholder:text-placeholder"
          />
          <div className="flex justify-end border-t border-foreground/6 px-4 py-2">
            <span className="font-mono text-xs tabular-nums text-muted-foreground">
              {text.length} / {INSTRUCTIONS_MAX}
            </span>
          </div>
        </div>
        {instructions.data && text.trim() === "" ? (
          <div className="flex flex-wrap items-center gap-2 pt-4">
            <span className="text-xs text-muted-foreground">
              <T>Quick starters:</T>
            </span>
            {starters.map((line) => (
              <button
                key={line}
                type="button"
                onClick={() => appendStarter(line)}
                className="min-h-8 rounded-full border border-foreground/12 bg-card px-3 py-1 text-pac-sm leading-4.5 text-muted-foreground outline-none transition-colors hover:border-foreground/25 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring pointer-coarse:min-h-11"
              >
                + {line}
              </button>
            ))}
          </div>
        ) : null}
        <div className="mt-5 flex min-h-9 items-center gap-2">
          {dirty ? (
            <>
              <PillButton disabled={busy || api === null} onClick={() => void save()}>
                {busy ? <Spinner size="sm" /> : null}
                <T>Save</T>
              </PillButton>
              <PillButton tone="ghost" disabled={busy} onClick={() => setDraft(null)}>
                <T>Cancel</T>
              </PillButton>
            </>
          ) : (
            <p className="text-xs leading-5 text-muted-foreground">
              {gt`Changes apply to new and ongoing Agent sessions on this computer.`}
            </p>
          )}
        </div>
        <InlineError error={error ?? instructions.error} />
      </div>
    </section>
  );
}
