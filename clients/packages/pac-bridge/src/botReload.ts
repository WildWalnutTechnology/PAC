// A targeted Bot or thread link must go through its own selection flow.
// This route is shared by the Electron navigation observer and the renderer.
export function isDesktopBotHome(href: string) {
  if (!/^t3code:\/\/app\/#\/pac\/bots(?:\/chats)?\/?(?:[?#]|$)/u.test(href)) return false;
  const query = href.indexOf("?");
  if (query === -1) return true;
  const params = new URLSearchParams(href.slice(query + 1).split("#")[0]);
  return !["bot", "thread", "botId", "threadId"].some((key) => params.has(key));
}

export const botHandoffMs = 2_000;

// Bind a live Bot session to one account, workspace and credential across a
// renderer reload. The main process never needs the credential itself.
export async function botReloadBinding(email: string, id: string, authorization: string) {
  const bytes = new TextEncoder().encode(JSON.stringify([email, id, authorization]));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
