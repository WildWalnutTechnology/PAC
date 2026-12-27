import type { ProviderInstanceId, ServerProvider } from "@t3tools/contracts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as Effect from "effect/Effect";

// The initiating driver refreshes itself. Its peers can still show the old account
// until a filesystem watch fires, and not all credential stores provide that signal.
export const refreshLoginPeers = Effect.fn("PAC.refreshLoginPeers")(function* (
  instances: readonly ProviderInstance[],
  instanceId: ProviderInstanceId,
  binding: NonNullable<NonNullable<ProviderInstance["auth"]>["credentialBinding"]>,
) {
  const peers = instances.filter(
    (item) =>
      item.enabled &&
      item.instanceId !== instanceId &&
      item.auth?.credentialBinding?.owner === binding.owner &&
      item.auth.credentialBinding.key === binding.key,
  );
  yield* Effect.forEach(
    peers,
    (peer) =>
      Effect.gen(function* () {
        const current = yield* peer.snapshot.getSnapshot;
        if (!current.installed || current.auth.canLogout === false) return;
        yield* peer.invalidateCaches ?? Effect.void;
        yield* peer.snapshot.refresh;
      }).pipe(Effect.ignoreCause({ log: true })),
    { discard: true, concurrency: 4 },
  );
});

// Reading the model catalog does not grant permission to inspect shared login relationships.
export const withoutCredentialScopes = (providers: readonly ServerProvider[]) =>
  providers.some((provider) => provider.auth.credentialScope !== undefined)
    ? withCredentialScopes([], providers)
    : providers;

// Group by exactly the same binding the auth service uses to release sessions.
// Keys can contain local paths. Only send IDs from this computer's visible catalog.
export function withCredentialScopes(
  instances: readonly ProviderInstance[],
  providers: readonly ServerProvider[],
): readonly ServerProvider[] {
  const visible = new Set(providers.map((provider) => provider.instanceId));
  const groups = new Map<string, ProviderInstanceId[]>();
  for (const { instanceId, auth } of instances) {
    const binding = auth?.credentialBinding;
    if (!binding) continue;
    const key = `${binding.owner}:${binding.key}`;
    const ids = groups.get(key) ?? [];
    ids.push(instanceId);
    groups.set(key, ids);
  }
  const scopes = new Map<ProviderInstanceId, ProviderInstanceId[]>();
  for (const ids of groups.values()) {
    // A partial list must not advertise an isolated login during a catalog update.
    if (ids.some((id) => !visible.has(id))) continue;
    ids.sort();
    for (const id of ids) scopes.set(id, ids);
  }
  return providers.map((provider) => {
    const scope = scopes.get(provider.instanceId);
    const { credentialScope: previous, ...auth } = provider.auth;
    if (
      previous === scope ||
      (scope && previous?.length === scope.length && previous.every((id, i) => id === scope[i]))
    )
      return provider;
    return { ...provider, auth: scope ? { ...auth, credentialScope: scope } : auth };
  });
}
