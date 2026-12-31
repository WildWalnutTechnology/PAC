import { Persistence } from "@t3tools/client-runtime/platform";
import * as Schema from "effect/Schema";
import { activeSshDiagnostic, localSshProblem } from "./computerSync.logic";

const isPersistenceError = Schema.is(Persistence.ConnectionPersistenceError);

export function isLocalRegistrationFailure(cause: unknown): boolean {
  return isPersistenceError(cause) && cause.operation === "register-connection";
}

/** The SSH adapter can wrap a host-key rejection in a transient preparation error. */
export function retryableRegistrationFailure(cause: unknown): boolean {
  if (isLocalRegistrationFailure(cause)) return false;
  const tagged = typeof cause === "object" && cause !== null ? cause : null;
  const tag = tagged && "_tag" in tagged ? tagged._tag : null;
  const detail = tagged && "detail" in tagged ? String(tagged.detail) : "";
  const text = activeSshDiagnostic([String(cause), detail].join(" "));
  if (
    tag === "ConnectionBlockedError" ||
    localSshProblem(text) !== null ||
    /host[ -]?key|remote host identification|permission denied|publickey|authentication failed|unauthori[sz]ed|forbidden|sign in|signed out|cancel(?:led|ed)|credential|\b(?:401|403)\b|主机密钥|权限不足|登录失效/iu.test(
      text,
    )
  )
    return false;
  return (
    tag === "ConnectionTransientError" ||
    /timed? out|timeout|could not be reached|unreachable|connection (?:closed|refused|reset|aborted)|no route to host|network|failed to fetch|fetch failed|offline|temporarily unavailable|not ready|\b(?:EAI_AGAIN|ENOTFOUND|EHOSTUNREACH|ECONN\w+|ENET\w+|ETIMEDOUT|429|5\d\d)\b|超时|网络不可用|暂时不可用/iu.test(
      text,
    )
  );
}

/** One interruptible backoff per unregistered computer. The environment runtime owns saved ones. */
export class RegistrationRetry {
  readonly #controller = new AbortController();
  #resume: (() => void) | null = null;

  get signal() {
    return this.#controller.signal;
  }

  wake(): void {
    this.#resume?.();
  }

  cancel(): void {
    this.#controller.abort();
    this.wake();
  }

  async run<T>(
    attempt: (signal: AbortSignal) => Promise<T>,
    onFailure: (cause: unknown, retrying: boolean) => void,
    online = () => navigator.onLine !== false,
  ): Promise<T | null> {
    let backoff = 1_000;
    while (!this.signal.aborted) {
      if (!online()) {
        await this.#wait(null);
        continue;
      }
      try {
        const result = await attempt(this.signal);
        return this.signal.aborted ? null : result;
      } catch (cause) {
        if (this.signal.aborted) break;
        const retrying = retryableRegistrationFailure(cause);
        onFailure(cause, retrying);
        if (!retrying || this.signal.aborted) break;
        await this.#wait(Math.min(30_000, Math.round(backoff * (0.8 + Math.random() * 0.4))));
        backoff = Math.min(30_000, backoff * 2);
      }
    }
    return null;
  }

  #wait(delay: number | null) {
    return new Promise<void>((resolve) => {
      const resume = () => {
        if (timer !== null) clearTimeout(timer);
        this.#resume = null;
        resolve();
      };
      const timer = delay === null ? null : setTimeout(resume, delay);
      this.#resume = resume;
    });
  }
}
