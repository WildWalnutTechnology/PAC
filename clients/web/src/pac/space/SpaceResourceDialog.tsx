

import { TouchLoading } from "../cache/PhoneLoading";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  CommandId,
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ThreadId,
  type OrchestrationV2ThreadTranscript,
} from "@t3tools/contracts";
import { BOTS, type Bot } from "@t3tools/pac-contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import { useGT } from "gt-react";
import { useState, useEffect, useLayoutEffect, useRef } from "react";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogHeader,
  DialogTitle,
  DialogPanel,
  DialogFooter,
  DialogPopup,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { useAtomValue } from "@effect/atom-react";
import { serverEnvironment, EMPTY_SERVER_PROVIDERS } from "~/state/server";
import { newThreadId, randomUUID } from "~/lib/utils";
import { resolveProjectDefaultProviderModelSelection } from "~/providerInstances";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useProject, useServerConfigs } from "~/state/entities";
import { orchestrationEnvironment } from "~/state/orchestration";
import { projectEnvironment } from "~/state/projects";
import { useAtomCommand } from "~/state/use-atom-command";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { EditBotDialog, PersonaDialog } from "../bots/BotDialogs";
import { WorkspaceBotDialog } from "../bots/WorkspaceBotDialog";
import { useProjectBotList } from "../bots/ProjectBotRows";
import { uploadFile } from "../files/uploadRunner";
import type { SpaceEvent, SpaceNode, SpaceOverviewInput } from "./spaceOverview.types";

export type ResourceAction =
  | { kind: "session" | "bot" | "file" }
  | { kind: "messages"; node: SpaceNode; quote?: SpaceEvent }
  | { kind: "profile" | "instructions"; node: SpaceNode };

interface Props {
  project: SpaceOverviewInput;
  action: ResourceAction;
  homeRoot: string | undefined;
  onClose: () => void;
  onSaved: (id: string) => void;
  onFile: (path: string) => void;
}

export default function SpaceResourceDialog(props: Props) {
  const { action, project, onClose } = props;
  const { environmentId, api } = project;
  const gt = useGT();
  const list = useProjectBotList(environmentId);
  const [refreshing, setRefreshing] = useState(false);
  const close = (open: boolean) => {
    if (!open) onClose();
  };
  const saveBot = async (bot: Bot) => {
    await list.reload();
    props.onSaved("bot:" + bot.botId);
  };
  if (action.kind === "bot")
    return (
      <WorkspaceBotDialog
        target={{
          environmentId,
          projectId: project.projectId,
          title: project.name,
          workspaceRoot: project.workspace,
        }}
        onClose={onClose}
        onCreated={(bot) => props.onSaved("bot:" + bot.botId)}
      />
    );
  if (action.kind === "profile" || action.kind === "instructions") {
    const bot = list.data?.bots.find((b) => b.botId === action.node.botId);
    if (bot)
      return action.kind === "profile" ? (
        <EditBotDialog
          environmentId={environmentId}
          bot={bot}
          onOpenChange={close}
          onSave={async (patch) => saveBot(await api.patch<Bot>(BOTS.one(bot.botId), patch))}
        />
      ) : (
        <Instructions key={bot.botId} project={project} bot={bot} onClose={onClose} />
      );
    const loading = refreshing || (!list.data && !list.failed);
    return (
      <ReadDialog
        title={action.node.label}
        onClose={onClose}
        retry={
          loading
            ? undefined
            : () => {
                setRefreshing(true);
                void Promise.resolve(list.reload()).finally(() => setRefreshing(false));
              }
        }
      >
        {((
          <p>{gt`Could not complete the action`}</p>
        ))}
      </ReadDialog>
    );
  }
  if (action.kind === "messages")
    return (
      <Messages
        key={action.node.threadId}
        project={project}
        node={action.node}
        quote={action.quote}
        onClose={onClose}
      />
    );
  return <ResourceForm {...props} />;
}

function ReadDialog({
  title,
  onClose,
  children,
  retry,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  retry?: (() => void) | undefined;
}) {
  const gt = useGT();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup data-pac-task-dialog="" className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <DialogPanel className="max-h-[65dvh] overflow-auto">{children}</DialogPanel>

      </DialogPopup>
    </Dialog>
  );
}

function Instructions({
  project,
  bot,
  onClose,
}: {
  project: SpaceOverviewInput;
  bot: Bot;
  onClose: () => void;
}) {
  const gt = useGT();
  const [initial, setInitial] = useState<string | null>(null);
  const [error, setError] = useState("");
  const { api } = project;
  const id = bot.botId;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- request the full instructions only for the bot being edited.
  useEffect(() => {
    if (error) return;
    const controller = new AbortController();
    void api.get<{ instructions: string }>(BOTS.one(id), { signal: controller.signal }).then(
      (data) => {
        if (!controller.signal.aborted) setInitial(data.instructions ?? "");
      },
      (e) => {
        if (!controller.signal.aborted) setError(String(e));
      },
    );
    return () => controller.abort();
  }, [api, id, error]);
  if (initial === null)
    return (
      <ReadDialog title={bot.name} onClose={onClose} retry={error ? () => setError("") : undefined}>
        {((
          error || <TouchLoading />
        ))}
      </ReadDialog>
    );
  return (
    <PersonaDialog
      bot={bot}
      initial={initial}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      onSave={async (instructions) => {
        await api.post(BOTS.persona(id), { instructions });
      }}
    />
  );
}

function Messages({
  project,
  node,
  quote,
  onClose,
}: {
  project: SpaceOverviewInput;
  node: SpaceNode;
  quote: SpaceEvent | undefined;
  onClose: () => void;
}) {
  const gt = useGT();
  const [transcript, setTranscript] = useState<OrchestrationV2ThreadTranscript>();
  const [error, setError] = useState("");
  const { environmentId } = project;
  const id = node.threadId!;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- load a single conversation on demand and cancel the read when its dialog closes.
  useEffect(() => {
    if (error) return;
    const controller = new AbortController();
    void runAtomCommand(
      appAtomRegistry,
      orchestrationEnvironment.threadTranscript,
      { environmentId, input: { threadId: ThreadId.make(id) } },
      { signal: controller.signal, reportFailure: false },
    ).then((result) => {
      if (controller.signal.aborted) return;
      if (result._tag === "Failure") setError(String(squashAtomCommandFailure(result)));
      else setTranscript(result.value);
    });
    return () => controller.abort();
  }, [environmentId, id, error]);
  const messages = transcript?.items.flatMap(({ item }) =>
    item.type === "assistant_message" || item.type === "user_message" ? [item] : [],
  );
  const target = useRef<HTMLElement>(null);
  const match =
    quote?.messageId &&
    messages?.find((item) => item.type === "user_message" && item.messageId === quote.messageId);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- center the original message after the transcript mounts inside the dialog.
  useLayoutEffect(() => {
    if (match) target.current?.scrollIntoView({ block: "center" });
  }, [match]);
  return (
    <ReadDialog title={node.label} onClose={onClose} retry={error ? () => setError("") : undefined}>
      {quote && !match && (messages || error) && (
        <blockquote className="mb-5 border-s-2 border-pac-focus ps-3 text-sm whitespace-pre-wrap wrap-anywhere">
          {quote.title}
        </blockquote>
      )}
      {(error ? (
        <p role="alert">{error}</p>
      ) : !messages ? (
        <TouchLoading />
      ) : !messages.length ? (
        gt`No messages yet`
      ) : (
        messages.map((item) => (
          <article
            key={item.id}
            ref={item === match ? target : undefined}
            data-space-message={item.messageId}
            aria-current={item === match || undefined}
            className="mb-4 text-sm aria-current:rounded-lg aria-current:bg-pac-focus/10 aria-current:p-3"
          >
            <div className="mb-1 text-xs font-medium text-pac-muted">
              {item.type === "user_message" ? gt`User` : gt`Assistant`}
            </div>
            <p className="whitespace-pre-wrap wrap-anywhere">
              {item.text}
              {item.textOmitted ? "…" : ""}
            </p>
            {item.attachments?.map((file) => (
              <p className="text-xs text-pac-muted" key={file.id}>
                {file.name}
              </p>
            ))}
          </article>
        ))
      ))}
    </ReadDialog>
  );
}

function ResourceForm({ project, action, onSaved, onFile, onClose, homeRoot }: Props) {
  const gt = useGT();
  const { environmentId, workspace } = project;
  const projectId = ProjectId.make(project.projectId);
  const target = useProject(scopeProjectRef(environmentId, projectId));
  const config = useServerConfigs().get(environmentId);
  const settings = config?.settings ?? DEFAULT_SERVER_SETTINGS;
  const defaults = resolveProjectSettings(settings, projectId, target).settings;
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const [openedAt] = useState(() => Date.now());
  const model = resolveNewThreadModelSelection({
    projectId,
    settings,
    providers,
    now: openedAt,
    defaultSelection:
      defaults.defaultModelSelection ??
      resolveProjectDefaultProviderModelSelection(providers, settings, projectId),
    fallbackSelection: settings.fallbackModelSelection ?? null,
  }).selection;
  const write = useAtomCommand(projectEnvironment.writeFile);
  const dispatch = useOrchestrationCommand(orchestrationEnvironment.v2.dispatchCommand);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const file = action.kind === "file";
  const value = name.trim();
  const valid = value && (!file || (!/[\\/:]/u.test(value) && value !== "." && value !== ".."));
  const submit = async (upload?: File) => {
    if (busy) return;
    setError("");
    setBusy(true);
    const save = async () => {
      if (file) {
        if (upload && homeRoot != null) {
          const { entry } = await uploadFile(
            project.api,
            upload,
            homeRoot ? homeRoot + "/" + upload.name : upload.name,
            { askConflict: async () => "keep-both" },
          );
          onFile(entry.name);
        } else {
          // A null body is an exclusive create. Never replace an existing file.
          const result = await write({
            environmentId,
            input: { cwd: workspace, relativePath: value, contents: null },
          });
          if (result._tag === "Failure") throw squashAtomCommandFailure(result);
          onFile(value);
        }
      } else if (action.kind === "session" && model) {
        const threadId = newThreadId();
        const result = await dispatch({
          environmentId,
          input: {
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(randomUUID()),
            threadId,
            projectId,
            title: value,
            titleRenamed: true,
            modelSelection: model,
            runtimeMode: defaults.defaultRuntimeMode,
            interactionMode: "default",
            branch: null,
            worktreePath: null,
          },
        });
        if (result._tag === "Failure") throw squashAtomCommandFailure(result);
        onSaved("session:" + threadId);
      }
    };
    await save()
      .catch((e: unknown) => setError(String(e)))
      .finally(() => setBusy(false));
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogPopup data-pac-task-dialog="">
        <form
          className="flex flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            if (valid) void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>{file ? gt`New file` : gt`New thread`}</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <label className="flex flex-col gap-2 text-sm">
              {file ? gt`File name` : gt`Name`}
              <Input
                value={name}
                onChange={(event) => setName(event.target.value)}
                disabled={busy}
              />
            </label>
            <p className="text-xs break-all text-pac-muted">
              {[
                project.name,
                project.computerName,
                action.kind === "session"
                  ? (model?.model ?? gt`No providers available`)
                  : file
                    ? workspace
                    : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
            {error && (
              <p role="alert" className="text-sm text-destructive-foreground">
                {error}
              </p>
            )}
          </DialogPanel>
          <DialogFooter>
            {file && homeRoot != null && (
              <label className="mr-auto cursor-pointer rounded-full px-3 py-2 text-sm hover:bg-muted focus-within:ring-1 focus-within:ring-inset">
                {gt`Upload files…`}
                <input
                  className="sr-only"
                  type="file"
                  disabled={busy}
                  onChange={(e) => {
                    const selected = e.target.files?.[0];
                    if (selected) void submit(selected);
                    e.target.value = "";
                  }}
                />
              </label>
            )}
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
              {(gt`Cancel`)}
            </Button>
            <Button
              type="submit"
              disabled={busy || !valid || (action.kind === "session" && !model)}
            >
              {gt`Create`}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
