import { request } from "@t3tools/client-runtime/rpc";
import { createEnvironmentQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import {
  WS_METHODS,
  type EnvironmentId,
  type PullRequestListResult,
  type PullRequestListEntry,
  type RepositoryIdentity,
  type VcsStatusResult,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { connectionAtomRuntime } from "~/connection/runtime";
import { useEnvironmentQuery } from "~/state/query";
import { hostedRepository, repositoryFromPr, type Repository } from "./projectGit";

type CheckoutRef = Pick<PullRequestListEntry, "projectId" | "host" | "repository" | "number">;
export type HistoryStatus = "loading" | "unavailable" | "empty";

// A tracked folder has no repository identity in workspace.listFolders. When there
// are several checkouts, resolve one representative PR per remote, never a title
// or folder-name match. Keep only the returned checkout path, not account data.
export const checkoutPaths = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "pac:space:checkout-paths",
  execute: (refs: readonly CheckoutRef[]) =>
    Effect.forEach(
      refs,
      (ref) =>
        request(WS_METHODS.pullRequestsRouting, ref).pipe(
          Effect.map(({ workspaceRoot }) => ({
            workspaceRoot,
            host: ref.host,
            repository: ref.repository,
          })),
          Effect.timeout("5 seconds"),
          Effect.orElseSucceed(() => null),
        ),
      { concurrency: 4 },
    ),
});

export function useProjectRemote(input: {
  environmentId: EnvironmentId;
  projectId: string;
  cwd: string;
  identity: RepositoryIdentity | null | undefined;
  multiple: boolean;
  git: VcsStatusResult | null;
  list: PullRequestListResult | null;
  listError: string | null;
}) {
  const { environmentId, projectId, cwd, identity, multiple, git, list } = input;
  const known = hostedRepository(identity) ?? (git?.pr ? repositoryFromPr(git.pr.url) : undefined);
  const refs = new Map<string, CheckoutRef>();
  if (!known) {
    for (const { projectId: id, host, repository, number } of list?.entries ?? []) {
      if (id !== projectId) continue;
      const key = host.toLowerCase() + " " + repository.toLowerCase();
      if (!refs.has(key)) refs.set(key, { projectId: id, host, repository, number });
    }
  }
  const candidates = [...refs.values()];
  const resolve = candidates.length > 1 || (multiple && candidates.length > 0);
  const paths = useEnvironmentQuery(
    resolve ? checkoutPaths({ environmentId, input: candidates }) : null,
  );
  const selected = resolve
    ? paths.data?.find((path) => path?.workspaceRoot === cwd)
    : candidates[0];
  const remote: (Repository & { origin?: string | undefined }) | undefined =
    known ?? selected ?? undefined;
  // Local status remains usable while the remote is being identified. Never
  // substitute another checkout's history when this one has no route.
  function historyStatus(): HistoryStatus | undefined {
    if (!git?.hasPrimaryRemote || remote || (!multiple && !resolve)) return;
    if (input.listError || paths.error) return "unavailable";
    if (!list || (resolve && !paths.data)) return "loading";
    if (
      !multiple ||
      paths.data?.includes(null) ||
      list.errors.length ||
      list.providers.some((provider) => !provider.configured)
    )
      return "unavailable";
    return "empty";
  }
  return { remote, history: historyStatus(), refresh: resolve ? paths.refresh : undefined };
}
