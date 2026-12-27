import type { AppInteraction } from "@pac/analytics";
import { beginSubmission } from "./analytics";
import { isPacApiError, type PacApi } from "./api";
import { pacApiScope } from "./cache/pacCache";

export async function trackSubmission<T>(
  api: PacApi,
  operation: AppInteraction,
  submit: () => Promise<T>,
  succeeded?: (value: T) => boolean,
): Promise<T> {
  return trackScopedSubmission(pacApiScope(api), operation, submit, succeeded);
}

// Extra desktop entry points can share an existing event without changing browser coverage.
export function trackDesktopSubmission<T>(
  api: PacApi,
  operation: AppInteraction,
  submit: () => Promise<T>,
  appId?: string,
): Promise<T> {
  return import.meta.env.VITE_PAC_WEB === "1"
    ? submit()
    : trackScopedSubmission(pacApiScope(api), operation, submit, undefined, appId);
}

export async function trackScopedSubmission<T>(
  environmentId: string | null,
  operation: AppInteraction,
  submit: () => Promise<T>,
  succeeded?: (value: T) => boolean,
  appId?: string,
): Promise<T> {
  const finish = beginSubmission(environmentId, operation, appId);
  try {
    const value = await submit();
    finish(!succeeded || succeeded(value) ? "success" : "failure");
    return value;
  } catch (error) {
    const cancelled =
      (isPacApiError(error) && error.kind === "aborted") ||
      (error instanceof DOMException && error.name === "AbortError");
    finish(cancelled ? "cancelled" : "failure");
    throw error;
  }
}
