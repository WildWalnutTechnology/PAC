import { HARNESS_CLI, type PacCliLoginStart, type PacCliLoginState } from "@t3tools/pac-contracts";
import { createStore } from "zustand";

import { isPacApiError, type PacApi } from "../api";

type LoginFailure =
  | "expired"
  | "code"
  | "denied"
  | "unavailable"
  | "notInstalled"
  | "inProgress"
  | "unknown";

export function loginFailure(message: string | null): LoginFailure {
  if (/code wasn't accepted|invalid.grant|invalid (?:authorization )?code/i.test(message ?? ""))
    return "code";
  if (/sign-in took too long|expired_token|code has expired/i.test(message ?? "")) return "expired";
  if (/access_denied|authorization (?:was )?denied/i.test(message ?? "")) return "denied";
  return "unknown";
}

export interface LoginView {
  phase: "idle" | "starting" | "authorize" | "checking" | "reconnecting" | "unconfirmed" | "failed";
  prompt?: Pick<PacCliLoginState, "id" | "url" | "code">;
  failure?: LoginFailure;
  replaceAttempt?: string;
}

const idle: LoginView = { phase: "idle" };
type Run = {
  api: () => PacApi | null;
  verify: () => Promise<void>;
  id?: string | undefined;
  submitted?: boolean;
  startedAt: number;
};

/** The computer owns the attempt. Both UI entry points observe it while the user visits other pages. */
export class HarnessLoginSession {
  readonly store = createStore<LoginView>(() => idle);
  private readonly instanceId: string;

  constructor(instanceId: string) {
    this.instanceId = instanceId;
  }

  private run: Run | undefined;
  private reauthenticating = false;

  get canCancel() {
    return Boolean(this.run?.id);
  }
  private timer?: ReturnType<typeof setTimeout>;

  private show(view: LoginView) {
    this.store.setState(view, true);
  }

  private finish(view: LoginView) {
    clearTimeout(this.timer);
    this.run = undefined;
    this.show(view);
  }

  async start(driver: string, api: Run["api"], verify: Run["verify"], alreadySignedIn = false) {
    if (this.run || this.store.getState().phase === "checking") return;
    const client = api();
    if (!client) return;
    const run: Run = { api, verify, startedAt: Date.now() };
    this.reauthenticating = alreadySignedIn;
    this.run = run;
    const { replaceAttempt } = this.store.getState();
    this.show({ phase: "starting" });
    try {
      const input: PacCliLoginStart = {
        driver,
        instanceId: this.instanceId,
        ...(replaceAttempt && { replaceAttempt }),
      };
      const state = await client.post<PacCliLoginState>(HARNESS_CLI.login, input);
      run.id = state.id;
      await this.observe(run, state);
    } catch (error) {
      if (this.run !== run) return;
      if (
        isPacApiError(error) &&
        error.code === "login_in_progress" &&
        typeof error.details === "string"
      ) {
        this.finish({ phase: "failed", failure: "inProgress", replaceAttempt: error.details });
      } else {
        this.finish({
          phase: "failed",
          failure:
            isPacApiError(error) && error.code === "not_installed" ? "notInstalled" : "unavailable",
        });
      }
    }
  }

  private async observe(run: Run, state: PacCliLoginState) {
    if (this.run !== run) return;
    switch (state.phase) {
      case "failed":
        this.finish({ phase: "failed", failure: loginFailure(state.message) });
        return;
      case "cancelled":
        this.finish(idle);
        return;
      case "succeeded":
        run.id = undefined;
        await this.check(run.verify);
        return;
      case "running":
        this.show({
          phase: run.submitted ? "checking" : state.url ? "authorize" : "starting",
          prompt: { id: state.id, url: state.url, code: state.code },
        });
        this.schedule(run);
    }
  }

  async check(verify: Run["verify"]) {
    this.show({ phase: "checking" });
    try {
      await verify();
    } catch {
      // A failed provider check can be retried without repeating authorization.
    }
    if (this.store.getState().phase === "checking") this.finish({ phase: "unconfirmed" });
  }

  private schedule(run: Run) {
    clearTimeout(this.timer);
    this.timer = setTimeout(async () => {
      if (this.run !== run || !run.id) return;
      try {
        const api = run.api();
        if (!api) throw new Error("disconnected");
        const next = await api.get<PacCliLoginState>(HARNESS_CLI.loginItem(run.id));
        await this.observe(run, next);
      } catch (error) {
        if (this.run !== run) return;
        if (isPacApiError(error) && error.status === 404) {
          this.finish({ phase: "failed", failure: "unknown" });
          return;
        }
        // The runtime expires a login after 15 minutes and retains the result for 10 more.
        if (Date.now() - run.startedAt >= 25 * 60_000) {
          this.finish({ phase: "failed", failure: "unavailable" });
          return;
        }
        this.show({ phase: "reconnecting" });
        this.schedule(run);
      }
    }, 1500);
  }

  async submit(code: string) {
    const run = this.run;
    const api = run?.api();
    if (!run?.id || !api) throw new Error("disconnected");
    if (run.submitted) return;
    run.submitted = true;
    this.show({ ...this.store.getState(), phase: "checking" });
    try {
      await api.post(HARNESS_CLI.loginInput(run.id), { text: code });
    } catch (error) {
      run.submitted = false;
      const prompt = this.store.getState().prompt;
      if (this.run === run && prompt?.url) this.show({ phase: "authorize", prompt });
      throw error;
    }
  }

  async cancel() {
    const run = this.run;
    const api = run?.api();
    if (!run?.id) return;
    if (!api) throw new Error("disconnected");
    const state = await api.delete<PacCliLoginState>(HARNESS_CLI.loginItem(run.id));
    await this.observe(run, state);
  }

  confirmed() {
    const phase = this.store.getState().phase;
    if (phase === "unconfirmed" || (phase !== "idle" && !this.reauthenticating)) this.finish(idle);
  }
}

const sessions = new Map<string, HarnessLoginSession>();
export function harnessLoginSession(environmentId: string, instanceId: string) {
  const key = JSON.stringify([environmentId, instanceId]);
  let session = sessions.get(key);
  if (!session) {
    session = new HarnessLoginSession(instanceId);
    sessions.set(key, session);
  }
  return session;
}
