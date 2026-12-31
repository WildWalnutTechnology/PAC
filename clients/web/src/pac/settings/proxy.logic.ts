import type { PacProxyType } from "@t3tools/pac-contracts";

export interface ProxyAddress {
  readonly type?: PacProxyType;
  readonly host: string;
  readonly port: string;
  readonly username: string;
  readonly password: string;
}

const decode = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

/**
 * One pasted line in the shapes proxy sellers use: `host:port:user:password`, `host:port`,
 * `user:password@host:port`, or a URL. Anything else gives null and stays ordinary text.
 */
export function parseProxyLine(line: string): ProxyAddress | null {
  const text = line.trim();
  const url = /^(http|socks5h?):\/\/(.+?)\/?$/iu.exec(text);
  if (!url && /^[a-z][a-z0-9+.-]*:\/\//iu.test(text)) return null;
  const scheme = url?.[1]?.toLowerCase();
  const rest = url?.[2] ?? text;
  const type = scheme ? ({ type: scheme.startsWith("socks") ? "socks5" : "http" } as const) : {};
  const at = rest.lastIndexOf("@");
  if (at > 0) {
    const address = /^([^\s:/]+):(\d{1,5})$/u.exec(rest.slice(at + 1));
    if (address) {
      const login = rest.slice(0, at);
      const colon = login.indexOf(":");
      const plain = scheme ? decode : (value: string) => value;
      return {
        ...type,
        host: address[1]!,
        port: address[2]!,
        username: plain(colon < 0 ? login : login.slice(0, colon)),
        password: colon < 0 ? "" : plain(login.slice(colon + 1)),
      };
    }
  }
  const parts = /^([^\s:/@]+):(\d{1,5})(?::([^\s:]+):(\S+))?$/u.exec(rest);
  return parts
    ? {
        ...type,
        host: parts[1]!,
        port: parts[2]!,
        username: parts[3] ?? "",
        password: parts[4] ?? "",
      }
    : null;
}
