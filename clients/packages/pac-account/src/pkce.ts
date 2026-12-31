/** PKCE (RFC 7636, S256) for the browser sign-in the control plane expects. */
const base64Url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/gu, "-")
    .replace(/\//gu, "_")
    .replace(/=+$/u, "");

export interface PkcePair {
  readonly verifier: string;
  readonly challenge: string;
}

export async function challengeFor(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

export async function createPkcePair(): Promise<PkcePair> {
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  return { verifier, challenge: await challengeFor(verifier) };
}

/**
 * The sign-in code from `<scheme>://app/account/callback?code=…`, or null when the link is
 * not that callback.
 */
export function readSignInCallback(link: string, scheme: string): string | null {
  if (!URL.canParse(link)) return null;
  const url = new URL(link);
  if (url.protocol !== `${scheme}:` || url.host !== "app") return null;
  if (url.pathname.replace(/\/+$/u, "") !== "/account/callback") return null;
  const code = url.searchParams.get("code") ?? "";
  return /^[a-f0-9]{64}$/u.test(code) ? code : null;
}
