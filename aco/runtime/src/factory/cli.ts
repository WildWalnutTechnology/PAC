/** Only the Factory scheduler assigns requestId. Reuse it after a restart or an uncertain send. */
export interface FactoryCliStart {
  readonly requestId: string;
  readonly projectId: string | null;
  readonly title: string;
  readonly prompt: string;
  readonly instanceId: string;
  readonly model: string;
  readonly files: readonly { readonly name: string; readonly url: string }[];
}

export interface FactoryCliState {
  readonly sessionId: string;
  readonly runId: string;
  readonly status: "running" | "waiting" | "done" | "error";
  readonly error?: string;
}

export interface FactoryCliBridge {
  start(input: FactoryCliStart): Promise<FactoryCliState>;
  progress(
    input: Pick<FactoryCliState, "sessionId" | "runId">,
  ): Promise<FactoryCliState | undefined>;
}
