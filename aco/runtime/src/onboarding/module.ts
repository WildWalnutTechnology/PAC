// oxlint-disable effecttsgo/node-builtin-import -- Keeps one small JSON file with node:fs outside Effect.
/**
 * 开机引导: GET / PUT the guide's progress on this computer. The `firstRun` flag lives here, not on
 * the device, so the guide runs once per computer whichever device connects first.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  isOnboardingStepId,
  isRequiredOnboardingStep,
  ONBOARDING,
  ONBOARDING_STEPS,
  type OnboardingMainBot,
  type OnboardingState,
  type OnboardingStateUpdate,
  type OnboardingStepId,
} from "@t3tools/pac-contracts";

import { json, type PacModule } from "../module.ts";
import { isRecord, nowIso, PacHttpError, readJson } from "../util.ts";

export const ONBOARDING_FILE = "onboarding.json";

export const initialOnboardingState = (): OnboardingState => ({
  firstRunCompletedAt: null,
  firstRunDeferredAt: null,
  currentStep: "welcome",
  steps: {},
  mainBot: null,
  updatedAt: null,
});

const invalid = (message: string) => new PacHttpError(400, "invalid_request", message);

function optionalText(value: unknown, key: string, max: number): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length > max) throw invalid(`${key} must be a string.`);
  return value.trim() === "" ? undefined : value;
}

function parseMainBot(value: unknown): OnboardingMainBot | null {
  if (value === null) return null;
  if (!isRecord(value)) throw invalid("mainBot must be an object or null.");
  const name = optionalText(value.name, "mainBot.name", 80);
  if (name === undefined) throw invalid("mainBot.name is required.");
  const harness = optionalText(value.harness, "mainBot.harness", 200);
  const model = optionalText(value.model, "mainBot.model", 200);
  const effort = optionalText(value.effort, "mainBot.effort", 60);
  const instructions = optionalText(value.instructions, "mainBot.instructions", 8000);
  const avatar = optionalText(value.avatar, "mainBot.avatar", 200);
  const botId = optionalText(value.botId, "mainBot.botId", 200);
  return {
    name: name.trim(),
    ...(harness === undefined ? {} : { harness }),
    ...(model === undefined ? {} : { model }),
    ...(effort === undefined ? {} : { effort }),
    ...(instructions === undefined ? {} : { instructions }),
    ...(avatar === undefined ? {} : { avatar }),
    ...(botId === undefined ? {} : { botId }),
  };
}

/** Checks a PUT body; throws a 400 PacHttpError for anything the guide would never send. */
export function parseOnboardingUpdate(body: unknown): OnboardingStateUpdate {
  if (!isRecord(body)) throw invalid("Body must be an object.");
  const update: OnboardingStateUpdate = {};
  if (body.currentStep !== undefined) {
    if (!isOnboardingStepId(body.currentStep)) throw invalid("Unknown step.");
    update.currentStep = body.currentStep;
  }
  if (body.steps !== undefined) {
    if (!isRecord(body.steps)) throw invalid("steps must be an object.");
    const steps: Partial<Record<OnboardingStepId, "done" | "skipped" | null>> = {};
    for (const [id, outcome] of Object.entries(body.steps)) {
      if (!isOnboardingStepId(id)) throw invalid(`Unknown step ${id}.`);
      if (outcome !== "done" && outcome !== "skipped" && outcome !== null) {
        throw invalid(`Step ${id} takes "done", "skipped" or null.`);
      }
      if (outcome === "skipped" && isRequiredOnboardingStep(id)) {
        throw invalid(`Step ${id} is required and cannot be skipped.`);
      }
      steps[id] = outcome;
    }
    update.steps = steps;
  }
  if (body.mainBot !== undefined) update.mainBot = parseMainBot(body.mainBot);
  if (body.firstRunCompleted !== undefined) {
    if (typeof body.firstRunCompleted !== "boolean") {
      throw invalid("firstRunCompleted must be a boolean.");
    }
    update.firstRunCompleted = body.firstRunCompleted;
  }
  if (body.deferSetup !== undefined) {
    if (body.deferSetup !== true || Object.keys(update).length !== 0) {
      throw invalid("deferSetup must be sent alone and set to true.");
    }
    update.deferSetup = true;
  }
  return update;
}

/** The state after an update; finishing needs every required step done. */
export function applyOnboardingUpdate(
  state: OnboardingState,
  update: OnboardingStateUpdate,
  at: string,
): OnboardingState {
  const steps = { ...state.steps };
  for (const [id, outcome] of Object.entries(update.steps ?? {}) as Array<
    [OnboardingStepId, "done" | "skipped" | null]
  >) {
    if (outcome === null) delete steps[id];
    else steps[id] = { outcome, at };
  }
  let firstRunCompletedAt = state.firstRunCompletedAt;
  if (update.firstRunCompleted === true && firstRunCompletedAt === null) {
    const missing = ONBOARDING_STEPS.filter(
      (step) => step.required && steps[step.id]?.outcome !== "done",
    ).map((step) => step.id);
    if (missing.length > 0) {
      throw new PacHttpError(409, "steps_missing", "Required steps are not done yet.", {
        missing,
      });
    }
    firstRunCompletedAt = at;
  }
  if (update.firstRunCompleted === false) firstRunCompletedAt = null;
  return {
    firstRunCompletedAt,
    firstRunDeferredAt:
      firstRunCompletedAt !== null || update.firstRunCompleted === false
        ? null
        : (state.firstRunDeferredAt ?? (update.deferSetup ? at : null)),
    currentStep: update.currentStep ?? state.currentStep,
    steps,
    mainBot: update.mainBot === undefined ? state.mainBot : update.mainBot,
    updatedAt: at,
  };
}

/** A stored file from an older or newer runtime keeps what it can read. */
export function readOnboardingState(raw: unknown): OnboardingState {
  const state = initialOnboardingState();
  if (!isRecord(raw)) return state;
  const steps: OnboardingState["steps"] = {};
  if (isRecord(raw.steps)) {
    for (const [id, value] of Object.entries(raw.steps)) {
      if (!isOnboardingStepId(id) || !isRecord(value)) continue;
      if ((value.outcome === "done" || value.outcome === "skipped") && typeof value.at === "string")
        steps[id] = { outcome: value.outcome, at: value.at };
    }
  }
  let mainBot: OnboardingMainBot | null = null;
  try {
    mainBot = raw.mainBot === undefined ? null : parseMainBot(raw.mainBot);
  } catch {
    mainBot = null;
  }
  return {
    firstRunCompletedAt:
      typeof raw.firstRunCompletedAt === "string" ? raw.firstRunCompletedAt : null,
    firstRunDeferredAt: typeof raw.firstRunDeferredAt === "string" ? raw.firstRunDeferredAt : null,
    currentStep: isOnboardingStepId(raw.currentStep) ? raw.currentStep : state.currentStep,
    steps,
    mainBot,
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : null,
  };
}

export class OnboardingStore {
  private readonly file: string;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(dataDir: string) {
    this.file = NodePath.join(dataDir, ONBOARDING_FILE);
  }

  read(): OnboardingState {
    try {
      return readOnboardingState(JSON.parse(NodeFS.readFileSync(this.file, "utf8")));
    } catch {
      return initialOnboardingState();
    }
  }

  /** Updates are applied one at a time, each on the latest state, then written atomically. */
  update(update: OnboardingStateUpdate): Promise<OnboardingState> {
    const next = this.queue.then(() => {
      const state = applyOnboardingUpdate(this.read(), update, nowIso());
      NodeFS.mkdirSync(NodePath.dirname(this.file), { recursive: true });
      const temporary = `${this.file}.${process.pid}.tmp`;
      NodeFS.writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
      NodeFS.renameSync(temporary, this.file);
      return state;
    });
    this.queue = next.catch(() => undefined);
    return next;
  }
}

export function createOnboardingModule(): PacModule {
  let store: OnboardingStore | undefined;
  const requireStore = () => {
    if (!store) throw new PacHttpError(503, "not_ready", "Onboarding is not running.");
    return store;
  };
  return {
    name: "onboarding",
    async start(ctx) {
      store = new OnboardingStore(ctx.dataDir);
    },
    async stop() {
      store = undefined;
    },
    service: () => store,
    routes: () => [
      { method: "GET", path: ONBOARDING.state, handle: async () => json(requireStore().read()) },
      {
        method: "PUT",
        path: ONBOARDING.state,
        handle: async (request) =>
          json(await requireStore().update(parseOnboardingUpdate(await readJson(request)))),
      },
    ],
  };
}

export const onboardingModule = createOnboardingModule();
