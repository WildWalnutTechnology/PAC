/**
 * 密码箱 · 卡片存入: a value the user saves in an agent's `request_secret` card is also kept in the
 * vault, so 设置 · 密码箱 lists every credential the user has given an agent, and later sessions
 * find it with `pac_vault_get` instead of asking again. T3's SecretRequests calls
 * `pacSaveSecretRequestToVault` once a card is saved; the secrets module installs the sink.
 */
import type { PacSecretInput } from "@t3tools/pac-contracts";

export interface PacSecretRequestField {
  readonly name: string;
  readonly label: string;
  readonly secret?: boolean | undefined;
}

export interface PacSecretRequestSaved {
  readonly threadId: string;
  readonly projectId: string;
  readonly label: string;
  readonly url?: string | undefined;
  readonly fields?: ReadonlyArray<PacSecretRequestField> | undefined;
  /** Each field's value by name; a request without fields has one entry named `undefined`. */
  readonly values: ReadonlyArray<readonly [string | undefined, string]>;
}

export type PacSecretRequestVaultSink = (saved: PacSecretRequestSaved) => void;

let sink: PacSecretRequestVaultSink | undefined;

export const setPacSecretRequestVaultSink = (next: PacSecretRequestVaultSink | undefined): void => {
  sink = next;
};

/** Throws what the sink throws; the caller logs it and the card's own answer still stands. */
export const pacSaveSecretRequestToVault = (saved: PacSecretRequestSaved): void => {
  sink?.(saved);
};

/** What T3 asks before opening a one-value card: is a saved vault value already the answer? */
export interface PacSecretRequestLookup {
  readonly threadId: string;
  readonly projectId: string;
  readonly label: string;
  readonly url?: string | undefined;
  /** Active ACO run. Older callers use the legacy thread-wide retry window. */
  readonly runId?: string;
  readonly requestNamespace: string;
  readonly requestKey: string;
  readonly checkKeyOnly?: boolean;
  readonly delivery: "secretRef" | "file";
  readonly reason: string;
  readonly placeholder?: string | undefined;
}

export type PacSecretRequestVaultValue =
  | { kind: "conflict" }
  | { kind: "saved"; name: string; handle: string }
  | { kind: "fresh"; name: string; value: string; complete(handle: string): string | undefined };

export type PacSecretRequestVaultLookup = (
  lookup: PacSecretRequestLookup,
) => Promise<PacSecretRequestVaultValue | undefined>;

let lookupSink: PacSecretRequestVaultLookup | undefined;

export const setPacSecretRequestVaultLookup = (
  next: PacSecretRequestVaultLookup | undefined,
): void => {
  lookupSink = next;
};

/** Throws what the lookup throws; the caller logs it and opens the card. */
export const pacFindSecretRequestInVault = (
  lookup: PacSecretRequestLookup,
): Promise<PacSecretRequestVaultValue | undefined> =>
  lookupSink?.(lookup) ?? Promise.resolve(undefined);

/** A card title without its parenthetical hint, e.g. "GitHub token（需 repo 权限）" → "github token". */
export function secretRequestTitleKey(title: string): string {
  return title
    .replace(/[（(][^（）()]*[）)]/gu, (hint) =>
      NON_TOKEN_FIELD.test(hint) || DISTINCT_SECRET_QUALIFIER.test(hint) ? hint : " ",
    )
    .replace(/\s+/gu, " ")
    .trim()
    .toLowerCase();
}

/** A request may explicitly identify a repository or account in parentheses. */
export function secretRequestHint(title: string): string {
  return Array.from(title.matchAll(/[（(]([^（）()]*)[）)]/gu), (match) =>
    match[1]!.trim().toLowerCase(),
  ).join("\n");
}

/** Origin plus case-sensitive path, without query, hash or trailing slash; null for anything but http(s). */
export function secretRequestPageKey(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return parsed.origin + parsed.pathname.replace(/\/+$/u, "");
  } catch {
    return null;
  }
}

const NON_TOKEN_FIELD =
  /\b(?:user(?:name)?|e-?mail|login|account|2fa|mfa|otp|totp|code|pin|captcha|password|passwd|passphrase)\b|用户名|邮箱|账号|账户|验证码|密码/iu;

const DISTINCT_SECRET_QUALIFIER =
  /\b(?:client|app|webhook|signing|ssh|gpg|pgp|refresh|session|consumer|private|public|encryption|master|recovery|backup|cookie|csrf|jwt|hmac|oauth)\b/iu;

const TOKEN_NOUN =
  /\b(?:personal\s+access\s+token|access\s+token|api\s*token|api\s*key|auth\s*token|bearer\s*token|pat|token|apikey)\b|令牌|密钥|秘钥/iu;

const TOKEN_FILLER =
  /\b(?:personal|access|api|auth|bearer|token|pat|key|apikey)\b|(?:个人)?访问令牌|令牌|密钥|秘钥/giu;

/**
 * Normalizes service-specific API token / PAT titles so wording variants like
 * "GitHub Personal Access Token", "GitHub token", and "GITHUB_TOKEN" map to "github".
 * Returns null for generic titles ("Token", "API Key"), login/2FA fields, or distinct secret types.
 */
export function secretRequestCanonicalTokenKey(title: string): string | null {
  const stripped = secretRequestTitleKey(title)
    .replace(/[_-]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  if (!stripped) return null;
  if (NON_TOKEN_FIELD.test(stripped) || DISTINCT_SECRET_QUALIFIER.test(stripped)) return null;
  if (!TOKEN_NOUN.test(stripped)) return null;
  const service = stripped.replace(TOKEN_FILLER, " ").replace(/\s+/gu, " ").trim();
  return service || null;
}

// Only unqualified, account-independent token pages can represent a missing URL.
const personalTokenPages = new Map([
  ["github", "https://github.com/settings/tokens"],
  ["gitlab", "https://gitlab.com/-/user_settings/personal_access_tokens"],
  ["cloudflare", "https://dash.cloudflare.com/profile/api-tokens"],
  ["openai", "https://platform.openai.com/api-keys"],
]);

/** Empty means unbound. Undefined means the supplied URL cannot authorize a delivery. */
export function secretRequestDestination(
  url: string | null | undefined,
  tokenKey: string | null,
): string | undefined {
  const personal = tokenKey ? personalTokenPages.get(tokenKey) : undefined;
  if (!url) return personal ?? "";
  try {
    const parsed = new URL(url);
    if (
      (parsed.protocol !== "https:" && parsed.protocol !== "http:") ||
      parsed.username ||
      parsed.password
    )
      return undefined;
    const page = parsed.origin + parsed.pathname.replace(/\/+$/u, "");
    const target = page + parsed.search + parsed.hash;
    if (
      tokenKey === "github" &&
      target === "https://github.com/settings/personal-access-tokens/new"
    )
      return personal;
    return target;
  } catch {
    return undefined;
  }
}

export function isOneTimeCode(label: string): boolean {
  const words = label.replace(/[_-]+/gu, " ");
  if (
    /\b(?:(?:one time|single use)\s+(?:password|passcode|code|pin)|(?:verification|pairing|authentication|authenticator|2fa|mfa|two factor)\s+(?:passcode|code|pin))\b|验证码|校验码|配对码|动态口令|动态密码|一次性(?:密码|口令)/iu.test(
      words,
    )
  )
    return true;
  // A TOTP seed and its generated code have different lifetimes, and a long-lived credential
  // for an MFA service ("DUO_MFA_TOKEN", "Twilio 2FA API key") is not a code either.
  return (
    /\b(?:otp|totp|2fa|mfa)\b/iu.test(words) &&
    !/\b(?:seed|secret|key|setup|password|recovery|backup|token|api|bearer|webhook)\b|种子|密钥|恢复|备用|令牌/iu.test(
      words,
    )
  );
}

const USERNAME_FIELD = /user|email|e-mail|login|account|账号|账户|用户名|邮箱/iu;

/** The vault item a saved card becomes; scope is the caller's to pick. */
export function vaultInputFromSecretRequest(
  saved: Pick<PacSecretRequestSaved, "label" | "url" | "fields" | "values">,
): Omit<PacSecretInput, "scope"> | null {
  const url = saved.url?.trim() ? saved.url.trim() : null;
  if (saved.fields === undefined) {
    const value = saved.values.find(([name]) => name === undefined)?.[1];
    return value
      ? { kind: isOneTimeCode(saved.label) ? "note" : "api_key", name: saved.label, value, url }
      : null;
  }
  const valueOf = new Map(saved.values);
  const entries = saved.fields.flatMap((field) => {
    const value = valueOf.get(field.name);
    return value ? [{ field, value }] : [];
  });
  const secrets = entries.filter((entry) => entry.field.secret !== false);
  const plain = entries.filter((entry) => entry.field.secret === false);
  const user =
    plain.find(
      (entry) => USERNAME_FIELD.test(entry.field.name) || USERNAME_FIELD.test(entry.field.label),
    ) ?? (plain.length === 1 ? plain[0] : undefined);
  const rest = plain.filter((entry) => entry !== user);
  const lines = (list: typeof entries) =>
    list.map((entry) => `${entry.field.label}: ${entry.value}`).join("\n");

  if (secrets.length === 1) {
    const { field, value } = secrets[0]!;
    const transient = [saved.label, field.name, field.label].some(isOneTimeCode);
    return {
      kind: transient ? "note" : user ? "login" : "api_key",
      name: saved.label,
      value,
      url,
      username: user?.value ?? null,
      notes: rest.length > 0 ? lines(rest) : null,
    };
  }
  // Several secrets (or none): one secure note holds every value, labelled.
  const all = entries.filter((entry) => entry !== user);
  if (all.length === 0) return null;
  return {
    kind: "note",
    name: saved.label,
    value: lines(all),
    url,
    username: user?.value ?? null,
  };
}
