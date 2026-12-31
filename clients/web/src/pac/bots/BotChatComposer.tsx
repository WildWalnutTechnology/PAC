import { appUsage, measureAppOperation } from "../analytics";
import { useGT } from "gt-react";
import { resolveProvidersForCwd } from "@t3tools/client-runtime/providerSkills";
import { useEnvironmentProviders } from "~/state/environments";
import { providerInstanceEntriesFor } from "~/providerInstances";
import { useOpenProviderSetup } from "~/components/chat/useComposerSelection";
import { observeBotEditor } from "./observeBotEditor";
import { newMessageId } from "~/lib/utils";
import { useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationOperateScope,
  isProviderDriverKind,
  type EnvironmentId,
  type ServerProvider,
} from "@t3tools/contracts";
import { PhoneSupervisorSend, botDraftRoute as route } from "./supervisor/phoneSupervisorDraft";
import { use, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ChatComposer,
  type ChatComposerHandle,
  type ChatComposerProps,
} from "~/components/chat/ChatComposer";
import { ComposerControl } from "~/components/chat/ComposerControl";
import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import { getTriggerDisplayModelName } from "~/components/chat/providerIconUtils";
import { ComposerSurface } from "~/components/chat/ComposerSurface";
import { pendingDraftWork } from "~/components/chat/pendingDraftWork";
import { composerRequiresModifier } from "@t3tools/client-runtime/composer-shortcut-context";
import { composerTargetKey, useComposerDraftStore } from "~/composerDraftStore";
import { isElectron } from "~/env";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { useTheme } from "~/hooks/useTheme";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useOpeningBotGrant } from "./useOpeningBotGrant";
import { botFrameWindow, postToBotFrame, useBotEditorReport } from "./botFrame";
import { botModelPicker, isBotCatalog, type BotCatalog } from "./botModelPicker";


import { phoneComposerModel } from "../touch/phoneComposerModel";

type Target = { id: string; instance: string };
type Placement = Target & {
  title: string;
  tone?: { background: string; ink: string } | null;
  busy: boolean;
  blocked: boolean;
  canPasteText?: boolean;
  canSteer: boolean;
  stoppable: boolean;
  hasFiles: boolean;
  model: string;
  catalog: BotCatalog | null;
  modelId: string;
  driver: string;
  effort: string;
  usedTokens: number | null;
  maxTokens: number | null;
  lane: { left: number; width: number } | null;
  welcome: boolean;
  phoneIntro?: string | undefined;
  modelLocked: boolean;
  modelOpen: boolean;
  left: number;
  width: number | "100%";
  bottom: number;
  covered: boolean;
};
// Only accept palette colours from the embedded app, never arbitrary CSS values.
function botTone(value: unknown) {
  if (!value || typeof value !== "object" || !("background" in value) || !("ink" in value))
    return null;
  const { background, ink } = value;
  const hex = /^#[0-9a-f]{6}$/i;
  return typeof background === "string" &&
    typeof ink === "string" &&
    hex.test(background) &&
    hex.test(ink)
    ? { background, ink }
    : null;
}
function positiveCount(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}
type Send = Target & {
  request: string;
  prompt: string;
  finish: ReturnType<typeof measureAppOperation>;
};
const noop = () => {};
const history = () => ({ entries: [], earlier: null });
function post(target: Target, action: string, data: Record<string, unknown> = {}) {
  postToBotFrame({
    type: "bot-composer",
    action,
    instance: target.instance,
    id: target.id,
    ...data,
  });
}
// The frame stays alive when a user leaves BOTS. Keep listening for this upload
// even after its editor unmounts, and only restore text to the originating draft.
export function pasteBotText(
  origin: string,
  environmentId: EnvironmentId,
  target: Target,
  text: string,
) {
  const frame = botFrameWindow();
  if (!frame) return false;
  const thread = route(environmentId, target.id);
  const key = composerTargetKey(thread);
  const request = newMessageId();
  const timeout = 120_000;
  const finish = (accepted: boolean) => {
    window.clearTimeout(timer);
    window.removeEventListener("message", receive);
    if (!accepted) {
      const store = useComposerDraftStore.getState();
      const prompt = store.getComposerDraft(thread)?.prompt ?? "";
      store.setPrompt(thread, prompt ? `${prompt}\n${text}` : text);
    }
    pendingDraftWork.end(key);
  };
  const receive = (event: MessageEvent) => {
    if (event.origin !== origin || event.source !== frame) return;
    const m = event.data;
    if (
      m?.source !== "pac-omb" ||
      m.type !== "bot-composer" ||
      m.instance !== target.instance ||
      m.id !== target.id
    )
      return;
    if (m.pasteAck === request) finish(m.accepted === true);
    else if (m.closed === true) finish(false);
  };
  const timer = window.setTimeout(() => finish(false), timeout);
  pendingDraftWork.begin(key);
  window.addEventListener("message", receive);
  try {
    // The two documents have different performance time origins.
    const expiresAt = performance.timeOrigin + performance.now() + timeout;
    post(target, "paste-text", { request, text, expiresAt });
  } catch {
    finish(false);
  }
  return true;
}

function placementOf(report: MessageEvent | null): Placement | null {
  if (!report) return null;
  const m = report.data;
  const s = m.state;
  // Older frames only report the box of their own editor and the model name.
  return {
    ...s,
    id: m.id,
    instance: m.instance,
    canPasteText: s.canPasteText === true,
    title: typeof s.title === "string" ? s.title : "",
    tone: botTone(s.tone),
    catalog: isBotCatalog(s.catalog) ? s.catalog : null,
    modelId: typeof s.modelId === "string" ? s.modelId : s.model,
    driver: typeof s.driver === "string" ? s.driver : "",
    effort: typeof s.effort === "string" ? s.effort : "",
    usedTokens: positiveCount(s.usedTokens),
    maxTokens: positiveCount(s.maxTokens),
    lane:
      Number.isFinite(s.lane?.left) && Number.isFinite(s.lane?.width) && s.lane.width > 0
        ? { left: s.lane.left, width: s.lane.width }
        : null,
    welcome: s.welcome === true,
    phoneIntro:
      typeof s.phoneIntro === "string" && /^(cast|portrait):[\w:@-]{1,128}$/.test(s.phoneIntro)
        ? s.phoneIntro
        : undefined,
    modelOpen: s.modelOpen === true,
  };
}

// The draft uses the very same editor and draft key as the live conversation. Only
// the frame can grant actions, so no size, file, model or send request leaves this state.
type OpeningDraft = { id: string; title: string };
function draftPlacement(draft: OpeningDraft): Placement {
  return {
    ...draft,
    instance: "",
    busy: false,
    blocked: true,
    canSteer: false,
    stoppable: false,
    hasFiles: false,
    model: "",
    catalog: null,
    modelId: "",
    driver: "",
    effort: "",
    usedTokens: null,
    maxTokens: null,
    lane: null,
    welcome: false,
    modelLocked: true,
    modelOpen: false,
    left: 0,
    width: "100%",
    bottom: 0,
    covered: false,
  };
}

export function BotChatComposer({
  environmentId,
  origin,
  draft,
  covered,
}: {
  environmentId: EnvironmentId;
  origin: string;
  draft?: OpeningDraft | null;
  covered?: boolean;
}) {
  const providers = useEnvironmentProviders();
  const live = placementOf(useBotEditorReport(origin));
  const slot = live ?? (draft && draftPlacement(draft));
  const pending = useRef<Send | null>(null);
  const [sending, setSending] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- bind only the active computer's Bot document
  useEffect(() => {
    if (!origin) return;
    const receive = (event: MessageEvent) => {
      if (event.origin !== origin || event.source !== botFrameWindow()) return;
      const m = event.data;
      if (
        m?.source !== "pac-omb" ||
        m.type !== "bot-composer" ||
        typeof m.instance !== "string" ||
        typeof m.id !== "string" ||
        !/^(bot|group):/.test(m.id)
      )
        return;
      const sent = pending.current;
      if (sent && m.ack === sent.request && sent.instance === m.instance && sent.id === m.id) {
        sent.finish(m.accepted === true ? "success" : "failure");
        pending.current = null;
        setSending(false);
        const store = useComposerDraftStore.getState();
        const thread = route(environmentId, sent.id);
        if (m.accepted === true && (store.getComposerDraft(thread)?.prompt ?? "") === sent.prompt)
          store.setPrompt(thread, "");
      }
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [origin, environmentId]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- leave an unacknowledged draft intact if the frame navigates
  useEffect(() => {
    if (!sending) return;
    const timer = window.setTimeout(() => {
      pending.current?.finish("cancelled");
      pending.current = null;
      setSending(false);
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [sending]);
  if (!slot || (typeof slot.width === "number" && slot.width <= 0)) return null;
  return (
    <BotEditor
      key={JSON.stringify([environmentId, slot.id])}
      slot={covered ? { ...slot, covered: true } : slot}
      providers={providers.get(environmentId)}
      environmentId={environmentId}
      sending={sending}
      pasteText={(text) => !pending.current && pasteBotText(origin, environmentId, slot, text)}
      onModelCommand={(action, data) => {
        if (action === "pick-model" || action === "follow-model")
          appUsage(environmentId).action("bot_model_change_requested");
        post(slot, action, data);
      }}
      submit={(prompt, mode) => {
        if (pending.current || slot.blocked || (!prompt.trim() && !slot.hasFiles)) return;
        const request = newMessageId();
        const usage = appUsage(environmentId);
        const finish = measureAppOperation(environmentId, "bot_send");
        pending.current = {
          id: slot.id,
          instance: slot.instance,
          request,
          prompt,
          finish: (result) => {
            finish(result);
            if (result !== "success") return;
            if (slot.id.startsWith("group:")) usage.action("bot_group_sent");
            if (slot.hasFiles) usage.action("bot_attachment_sent");
          },
        };
        setSending(true);
        post(slot, "send", { request, prompt, mode });
      }}
    />
  );
}

export function BotEditor({
  providers,
  environmentId,
  slot,
  sending,
  pasteText,
  onModelCommand,
  submit,
}: {
  environmentId: EnvironmentId;
  slot: Placement;
  providers: ReadonlyArray<ServerProvider> | undefined;
  sending: boolean;
  pasteText?: (text: string) => boolean;
  onModelCommand: (action: string, data: Record<string, unknown>) => void;
  submit: (prompt: string, mode: Parameters<ChatComposerProps["onSend"]>[1]) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const composer = useRef<ChatComposerHandle | null>(null);
  const prompt = useRef("");
  const images = useRef<ChatComposerProps["composerImagesRef"]["current"]>([]);
  const files = useRef<ChatComposerProps["composerFilesRef"]["current"]>([]);
  const terminals = useRef<ChatComposerProps["composerTerminalContextsRef"]["current"]>([]);
  const settings = useEnvironmentSettings(environmentId);
  const gt = useGT();
  const openProviderSetup = useOpenProviderSetup(environmentId);
  const statuses = resolveProvidersForCwd(providers ?? [], null);
  const entries = providerInstanceEntriesFor(statuses, settings, null);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const { resolvedTheme } = useTheme();
  const openingGrant = useOpeningBotGrant(slot.instance ? environmentId : null);
  const allowed =
    useEnvironmentScope(environmentId, AuthOrchestrationOperateScope) || openingGrant !== null;
  const ref = route(environmentId, slot.id);
  const handoff = use(PhoneSupervisorSend);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hand a phone send to the live editor only after the frame confirms its target and permissions.
  useEffect(() => {
    if (
      !handoff ||
      !slot.instance ||
      handoff.environmentId !== environmentId ||
      handoff.id !== slot.id
    )
      return;
    if (!allowed || slot.blocked || slot.covered || slot.busy || sending) return;
    const text = handoff.take();
    if (
      text &&
      !slot.hasFiles &&
      useComposerDraftStore.getState().getComposerDraft(ref)?.prompt === text
    )
      submit(text, undefined);
  }, [handoff, slot, environmentId, allowed, sending, ref, submit]);
  const focus = () => composer.current?.focusAtEnd();
  const { id, instance } = slot;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reserve exactly the measured height in the frame's conversation flow
  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    let visible = false;
    return observeBotEditor(el, (height) => {
      if (instance) post({ id, instance }, "size", { height });
      if (height && !visible && !window.matchMedia("(pointer: coarse)").matches) {
        const active = document.activeElement;
        if (
          !active?.closest(
            'input, textarea, [contenteditable="true"], [role="dialog"], [role="menu"]',
          )
        ) {
          composer.current?.focusAtEnd();
        }
      }
      visible = height > 0;
    });
  }, [id, instance]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- outside presses in the host don't reach the frame's popup listener
  useEffect(() => {
    if (!slot.modelOpen) return;
    const close = () => post({ id, instance }, "model", { close: true });
    const dismiss = (event: PointerEvent) => {
      if (!(
        event.target instanceof Element && event.target.closest("[data-chat-provider-model-picker]")
      ))
        close();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing) close();
    };
    window.addEventListener("pointerdown", dismiss, true);
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("pointerdown", dismiss, true);
      window.removeEventListener("keydown", escape);
    };
  }, [id, instance, slot.modelOpen]);
  const driver = isProviderDriverKind(slot.driver) ? slot.driver : null;
  const toolbarLayout = "standard";
  const phoneModel =
    toolbarLayout !== "standard" && !slot.catalog ? phoneComposerModel(slot.modelId) : undefined;
  const legacyLabel =
    !slot.catalog && slot.model
      ? (phoneModel?.label ??
        getTriggerDisplayModelName({ slug: slot.modelId, name: slot.model }, driver))
      : null;
  const pickerLocked = slot.modelLocked || slot.busy || slot.blocked || slot.covered || !allowed;
  const picker = slot.catalog
    ? botModelPicker(slot.catalog, entries, gt`Unavailable`, (action, data) => {
        if (!pickerLocked) onModelCommand(action, data);
      })
    : null;
  const lane = slot.lane ?? slot;
  const editor = (
    <div
      ref={host}
      data-pac-bot-editor=""
      // Native glass controls cannot rely on inherited visibility. Keep the
      // draft mounted, but withdraw its controls and their hit targets together.
      inert={slot.covered && document.documentElement.dataset.pacIos === "phone"}
      data-pac-bot-draft={instance ? undefined : ""}
      className={
        slot.lane || !instance
          ? "chat-composer-lane pointer-events-none absolute z-10"
          : "absolute z-10"
      }
      style={{
        ...(slot.tone && {
          "--pac-bot-fill": slot.tone.background,
          "--pac-bot-ink": slot.tone.ink,
        }),
        left: lane.left,
        width: lane.width,
        bottom: slot.bottom,
        visibility: slot.covered ? "hidden" : "visible",
      }}
    >
      <div
        data-pac-workspace-chat={slot.welcome ? undefined : ""}
        data-pac-workspace-draft={slot.welcome ? "" : undefined}
        data-chat-composer-stack="true"
        className="group/composer-stack pointer-events-auto relative z-10 mx-auto w-full max-w-(--chat-content-max-width)"
      >
        <ComposerSurface.Shell>
          <ComposerSurface.Host>
            <div className="relative z-10">
              <ChatComposer
                indirectUploadRoute={null}
                pacBot={{
                  title: slot.title,
                  hasFiles: slot.hasFiles,
                  // Older frames cannot confirm a paste. Leave their text in the editor.
                  pasteText: allowed && slot.canPasteText && pasteText ? pasteText : null,
                  attach: async (picked) => {
                    if (!allowed || slot.blocked) return false;
                    post(slot, "files", { files: picked });
                    return true;
                  },
                  picker,
                  pickerLocked,
                  legacyControls:
                    !slot.catalog && slot.model ? (
                      <ComposerControl
                        data-chat-provider-model-picker="true"
                        className="min-w-13 data-popup-open:bg-accent data-popup-open:text-foreground"
                        aria-label={[slot.model, slot.effort].filter(Boolean).join(", ")}
                        aria-haspopup="dialog"
                        aria-expanded={slot.modelOpen}
                        data-popup-open={slot.modelOpen ? "" : undefined}
                        data-composer-shortcut="composer.effort"
                        disabled={pickerLocked}
                        onClick={(event) => {
                          const box = event.currentTarget.getBoundingClientRect();
                          const offset =
                            (host.current?.getBoundingClientRect().left ?? lane.left) - lane.left;
                          post(slot, "model", {
                            left: box.left - offset,
                            right: box.right - offset,
                          });
                        }}
                      >
                        {phoneModel?.icon ??
                          (driver ? (
                            <ProviderInstanceIcon
                              driverKind={driver}
                              displayName={slot.model}
                              className="size-4"
                            />
                          ) : null)}
                        {((
                          legacyLabel
                        ))}
                        {slot.effort ? (
                          <span
                            data-composer-control-label={(undefined)}
                            className="text-muted-foreground"
                          >
                            {slot.effort}
                          </span>
                        ) : null}
                      </ComposerControl>
                    ) : null,
                }}
                pacContextWindow={
                  slot.usedTokens === null
                    ? null
                    : {
                        usedTokens: slot.usedTokens,
                        maxTokens: slot.maxTokens,
                        usedPercentage: slot.maxTokens
                          ? (slot.usedTokens / slot.maxTokens) * 100
                          : null,
                      }
                }
                composerDraftTarget={ref}
                environmentId={environmentId}
                canOperateThread={allowed && !slot.blocked}
                attachmentUploadsCapabilityKnown={false}
                supportsAttachmentUploads={false}
                supportsQuestionAttachments={false}
                maxFileAttachmentBytes={null}
                routeKind="server"
                routeThreadRef={ref}
                draftId={null}
                multipleModelSelections={null}
                supportsMultipleModels={false}
                onMultipleModelSelectionsChange={noop}
                activeThreadId={ref.threadId}
                activeThread={undefined}
                activeThreadRuns={[]}
                readPromptHistory={history}
                forceExpandedOnMobile
                projectSelectionRequired={false}
                phase={slot.busy ? "running" : "ready"}
                pacActivity={slot.busy ? "running" : "resting"}
                canInterrupt={slot.stoppable && allowed}
                isSendBusy={sending || (slot.blocked && Boolean(instance))}
                canResume={false}
                sendDisabledReason={instance ? null : gt`Connecting…`}
                isPreparingWorktree={false}
                canSteer={slot.canSteer}
                bannerItems={[]}
                resumeCompactionTokens={null}
                keepFullHistory={false}
                onToggleKeepFullHistory={noop}
                environmentUnavailable={null}
                activePendingApproval={null}
                pendingApprovals={[]}
                onHeldRequestIdsChange={noop}
                pendingUserInputs={[]}
                activePendingIsResponding={false}
                respondingRequestIds={[]}
                runtimeMode="auto"
                lockedProvider={null}
                providerStatuses={statuses}
                providerCatalogKnown={providers !== undefined}
                activeProjectDefaultModelSelection={null}
                activeThreadModelSelection={picker?.activeSelection ?? null}
                activeProjectId={null}
                compactThreadUnavailable
                compactDisabled
                resolvedTheme={resolvedTheme}
                settings={settings}
                keybindings={keybindings}
                getShortcutContext={() => ({
                  terminalFocus: false,
                  terminalOpen: false,
                  previewFocus: false,
                  previewOpen: false,
                  rightPanelOpen: false,
                  editableFocus: true,
                  modelPickerOpen: false,
                  composerFocus: true,
                  draftThreadRoute: false,
                  turnRunning: slot.busy,
                  composerEmpty: !prompt.current.trim() && !slot.hasFiles,
                  composerRequiresModifier: composerRequiresModifier(
                    settings.sendShortcut,
                    prompt.current,
                  ),
                  isWeb: !isElectron,
                  isDesktop: isElectron,
                })}
                terminalOpen={false}
                gitCwd={null}
                pullRequestProjectId={null}
                pullRequestRepository={null}
                threadPullRequests={undefined}
                onComposerOverlayHeightChange={noop}
                hidePermissionsChip
                pacPermissionsLocked
                promptRef={prompt}
                composerImagesRef={images}
                composerFilesRef={files}
                composerTerminalContextsRef={terminals}
                composerRef={composer}
                onPageScrollKeyDown={() => false}
                onPageScrollKeyUp={noop}
                onPageScrollRelease={noop}
                editingQueuedAttachments={null}
                onRemoveEditingQueuedAttachment={noop}
                onCompactContext={noop}
                onSend={(event, mode) => {
                  event?.preventDefault();
                  if (allowed) submit(prompt.current, mode);
                }}
                onSteerNextQueuedMessage={() => false}
                onResume={noop}
                onInterrupt={() => {
                  if (allowed && slot.stoppable) post(slot, "stop");
                }}
                onSelectActivePendingUserInputOption={() => false}
                onAdvanceActivePendingUserInput={noop}
                onDismissActivePendingUserInput={noop}
                onPreviousActivePendingUserInputQuestion={noop}
                onChangeActivePendingUserInputCustomAnswer={noop}
                onProviderModelSelect={picker?.pick ?? noop}
                onOpenProviderSetup={openProviderSetup}
                getModelDisabledReason={picker?.disabledReason ?? (() => null)}
                handleRuntimeModeChange={noop}
                focusComposer={focus}
                scheduleComposerFocus={focus}
                setThreadError={noop}
                onExpandImage={noop}
                onFileOpen={noop}
              />
            </div>
          </ComposerSurface.Host>
        </ComposerSurface.Shell>
        {slot.lane ? (
          <div
            aria-hidden
            className="h-[calc(env(safe-area-inset-bottom)+1rem)] sm:h-[calc(env(safe-area-inset-bottom)+1.25rem)]"
          />
        ) : null}
      </div>
    </div>
  );
  return (
    <>

      {editor}
    </>
  );
}
