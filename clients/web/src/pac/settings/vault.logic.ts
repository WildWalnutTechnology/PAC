/**
 * 密码箱: every credential this computer keeps, gathered from where each one is saved. Only what
 * the App already gets is read here (names, masked values, references); no value is ever present.
 */
import {
  CLOUD_SPEECH_LABELS,
  CloudSpeechProvider,
  EasDeviceHostConfig,
  isSecretReference,
  secretSettingsFields,
  type ServerSettings,
  SimlockDeviceHostConfig,
  TextGeneratorConfig,
  UsageLimitSourceConfig,
} from "@t3tools/contracts";
import { getProviderClient } from "@t3tools/client-runtime/provider-clients";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import type {
  ImConnection,
  McpServerInfo,
  PacSecretInfo,
  PacSecretKind,
} from "@t3tools/pac-contracts";

import {
  deriveProviderSettingsFields,
  type SettingsFormDefinition,
} from "~/components/settings/ProviderSettingsForm";
import { m, type MessageResolver } from "~/i18n/messages";
import { msg } from "gt-react";

import { pacPagePath } from "../pages.logic";

export type VaultGroup = "models" | "connectors" | "code" | "bots" | "devices" | "voice";

/** Display order of the groups. */
export const VAULT_GROUPS: ReadonlyArray<VaultGroup> = [
  "models",
  "connectors",
  "code",
  "bots",
  "devices",
  "voice",
];

/** How a credential is held: saved on the computer, read from a secret source, or a sign-in. */
export type VaultSource =
  | { readonly kind: "saved" }
  | { readonly kind: "reference"; readonly provider: string }
  | { readonly kind: "oauth" };

export interface VaultEntry {
  readonly id: string;
  /** What uses it: a provider, a connector, a host. */
  readonly owner: string;
  /** Which credential of the owner: a field label, a variable or header name. */
  readonly name: string;
  readonly group: VaultGroup;
  readonly source: VaultSource;
  /** The App path of the page where it is replaced or removed. */
  readonly manage: string;
}

export type VaultSettings = Pick<
  ServerSettings,
  | "providerInstances"
  | "sourceControlHosts"
  | "usageLimitSources"
  | "textGenerators"
  | "easDeviceHosts"
  | "simlockDeviceHosts"
  | "cloudSpeechCredentials"
>;

const settingsPath = (subpath: string) => pacPagePath("settings", subpath);

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** A saved literal arrives masked, so any non-empty text means one is kept. */
const sourceOf = (value: unknown): VaultSource | null =>
  isSecretReference(value)
    ? { kind: "reference", provider: value.provider }
    : typeof value === "string" && value.trim() !== ""
      ? { kind: "saved" }
      : null;

interface Slot {
  readonly field: string;
  /** The key of a record field, such as the host of a token. */
  readonly key: string | undefined;
  readonly source: VaultSource;
}

/** The secret fields of `value` that hold something; a record field gives one slot per key. */
function filledSlots(fields: ReadonlyArray<string>, value: unknown): ReadonlyArray<Slot> {
  if (!isRecord(value)) return [];
  return fields.flatMap<Slot>((field) => {
    const held = value[field];
    const direct = sourceOf(held);
    if (direct) return [{ field, key: undefined, source: direct }];
    if (!isRecord(held)) return [];
    return Object.entries(held).flatMap(([key, entry]) => {
      const source = sourceOf(entry);
      return source ? [{ field, key, source }] : [];
    });
  });
}

/** Credentials kept in the computer's settings: providers, Git hosts, generators, devices, voice. */
export function vaultSettingsEntries(
  settings: VaultSettings,
  resolve: MessageResolver = m,
): ReadonlyArray<VaultEntry> {
  const fromFields = (
    definition: SettingsFormDefinition,
    ownerId: string,
    owner: string,
    value: unknown,
    group: VaultGroup,
    manage: string,
  ): ReadonlyArray<VaultEntry> => {
    const labels = new Map(
      deriveProviderSettingsFields(definition, undefined, resolve).map(
        (field) => [field.key, field.label] as const,
      ),
    );
    const schema = definition.settingsSchema;
    const fields = "fields" in schema ? secretSettingsFields(schema) : [];
    return filledSlots(fields, value).map(({ field, key, source }) => ({
      id: `${ownerId}:${field}:${key ?? ""}`,
      owner,
      name: key ?? labels.get(field) ?? field,
      group,
      source,
      manage,
    }));
  };

  return [
    ...Object.entries(settings.providerInstances ?? {}).flatMap(([instanceId, instance]) => {
      const client = getProviderClient(instance.driver);
      const owner = instance.displayName ?? client?.label ?? instanceId;
      const manage = settingsPath("harness");
      return [
        ...(client
          ? fromFields(client, `provider:${instanceId}`, owner, instance.config, "models", manage)
          : []),
        ...(instance.environment ?? []).flatMap<VaultEntry>((variable) => {
          const source = isSecretReference(variable.value)
            ? sourceOf(variable.value)
            : variable.sensitive && (variable.valueRedacted === true || variable.value !== "")
              ? ({ kind: "saved" } as const)
              : null;
          return source
            ? [
                {
                  id: `provider:${instanceId}:env:${variable.name}`,
                  owner,
                  name: variable.name,
                  group: "models",
                  source,
                  manage,
                },
              ]
            : [];
        }),
      ];
    }),
    ...Object.entries(settings.textGenerators ?? {}).flatMap(([id, generator]) =>
      fromFields(
        { settingsSchema: TextGeneratorConfig },
        `text-generator:${id}`,
        generator.label ?? generator.baseUrl,
        generator,
        "models",
        settingsPath("model-api/threads"),
      ),
    ),
    ...Object.entries(settings.usageLimitSources ?? {}).flatMap(([id, source]) =>
      fromFields(
        { settingsSchema: UsageLimitSourceConfig },
        `usage-limit:${id}`,
        source.label ?? source.url,
        source,
        "models",
        settingsPath("harness"),
      ),
    ),
    ...sourceControlClients.definitions.flatMap((definition) =>
      definition.settings
        ? fromFields(
            { settingsSchema: definition.settings },
            `source-control:${definition.kind}`,
            definition.label,
            settings.sourceControlHosts?.[definition.kind],
            "code",
            settingsPath("code/source-control"),
          )
        : [],
    ),
    ...(settings.easDeviceHosts ?? []).flatMap((host) =>
      fromFields(
        { settingsSchema: EasDeviceHostConfig },
        `eas:${host.id}`,
        host.label,
        host,
        "devices",
        settingsPath("hardware/devices"),
      ),
    ),
    ...(settings.simlockDeviceHosts ?? []).flatMap((host) =>
      fromFields(
        { settingsSchema: SimlockDeviceHostConfig },
        `simlock:${host.id}`,
        host.label,
        host,
        "devices",
        settingsPath("hardware/devices"),
      ),
    ),
    ...CloudSpeechProvider.literals.flatMap<VaultEntry>((provider) => {
      const source = sourceOf(settings.cloudSpeechCredentials?.[provider]);
      return source
        ? [
            {
              id: `voice:${provider}`,
              owner: CLOUD_SPEECH_LABELS[provider],
              name: resolve(msg("API key")),
              group: "voice",
              source,
              manage: settingsPath("workspace/voice"),
            },
          ]
        : [];
    }),
  ];
}

/** Connector credentials: one per stored header or variable, or the sign-in of an OAuth server. */
export function vaultConnectorEntries(
  servers: ReadonlyArray<McpServerInfo>,
  signInLabel: string,
): ReadonlyArray<VaultEntry> {
  const manage = settingsPath("connectors");
  return servers
    .filter((server) => !server.disabled)
    .flatMap<VaultEntry>((server) => [
      ...(server.auth === "oauth"
        ? [
            {
              id: `connector:${server.name}:oauth`,
              owner: server.name,
              name: signInLabel,
              group: "connectors" as const,
              source: { kind: "oauth" } as const,
              manage,
            },
          ]
        : []),
      ...(server.secretNames ?? []).map((name) => ({
        id: `connector:${server.name}:${name}`,
        owner: server.name,
        name,
        group: "connectors" as const,
        source: { kind: "saved" } as const,
        manage,
      })),
    ]);
}

/** A config key of a chat connection that holds a credential (the runtime masks exactly these). */
const IM_SECRET_KEY = /token|secret/iu;

/** Tokens and signing secrets of the chat platforms Bots are connected to. */
export function vaultImEntries(
  connections: ReadonlyArray<ImConnection>,
): ReadonlyArray<VaultEntry> {
  return connections.flatMap((connection) =>
    Object.entries(connection.config ?? {})
      .filter(([key, value]) => IM_SECRET_KEY.test(key) && value !== "")
      .map(([key]) => ({
        id: `im:${connection.connectionId}:${key}`,
        owner: connection.title || connection.kind,
        name: key,
        group: "bots" as const,
        source: { kind: "saved" } as const,
        manage: pacPagePath("bots"),
      })),
  );
}

/** Entries by group in display order, leaving out the empty groups. */
export function groupVaultEntries(entries: ReadonlyArray<VaultEntry>): ReadonlyArray<{
  readonly group: VaultGroup;
  readonly entries: ReadonlyArray<VaultEntry>;
}> {
  return VAULT_GROUPS.map((group) => ({
    group,
    entries: entries.filter((entry) => entry.group === group),
  })).filter(({ entries: held }) => held.length > 0);
}

export type VaultFilterKind = "all" | PacSecretKind;

/** Resolves an item's kind, defaulting legacy runtime rows to "api_key". */
export function vaultItemKind(
  secret: Partial<Pick<PacSecretInfo, "kind" | "name" | "envVar">>,
): PacSecretKind {
  return secret.kind ?? "api_key";
}

/** Resolves the injected environment variable name, including legacy rows without `envVar`. */
export function vaultItemEnvVar(
  secret: Pick<PacSecretInfo, "kind" | "name" | "envVar">,
): string | null {
  if (secret.envVar !== undefined) return secret.envVar;
  return vaultItemKind(secret) === "api_key" ? secret.name : null;
}

/** Extracts a clean display hostname from a saved URL, or null when absent. */
export function vaultItemHost(url: string | null | undefined): string | null {
  const raw = url?.trim();
  if (!raw) return null;
  try {
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//iu.test(raw) ? raw : `https://${raw}`;
    return new URL(withScheme).hostname;
  } catch {
    return raw;
  }
}

/** Filters unified vault items by type and search query (title, URL, username, envVar). */
export function filterVaultItems(
  items: ReadonlyArray<PacSecretInfo>,
  filter: { readonly kind: VaultFilterKind; readonly query: string },
): ReadonlyArray<PacSecretInfo> {
  const q = filter.query.trim().toLowerCase();
  return items.filter((item) => {
    if (filter.kind !== "all" && vaultItemKind(item) !== filter.kind) return false;
    if (q.length === 0) return true;
    const envVar = vaultItemEnvVar(item);
    return [item.name, item.url, item.username, envVar].some(
      (field) => typeof field === "string" && field.toLowerCase().includes(q),
    );
  });
}

/** Generates a random password with upper, lower, digit and symbol characters. */
export function generateStrongPassword(length = 20): string {
  const pools = [
    "ABCDEFGHJKLMNPQRSTUVWXYZ",
    "abcdefghijkmnopqrstuvwxyz",
    "23456789",
    "!@#$%^&*_-+=",
  ];
  const all = pools.join("");
  const target = Math.max(length, pools.length);
  const bytes = new Uint32Array(target * 2);
  crypto.getRandomValues(bytes);
  const chars = pools.map((pool, i) => pool[bytes[i]! % pool.length]!);
  for (let i = pools.length; i < target; i++) {
    chars.push(all[bytes[i]! % all.length]!);
  }
  for (let i = chars.length - 1; i > 0; i--) {
    const j = bytes[target + i]! % (i + 1);
    const tmp = chars[i]!;
    chars[i] = chars[j]!;
    chars[j] = tmp;
  }
  return chars.join("");
}

/** Whether a search/deep-link asked specifically to open the external 1Password sources block. */
export function shouldForceOpenSecretProviders(rest: string, hash = ""): boolean {
  const head = rest.split("/")[0] ?? "";
  const normalizedHash = hash.replace(/^#/u, "");
  return head === "providers" || normalizedHash === "secret-providers";
}
