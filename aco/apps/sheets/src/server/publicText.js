// 表格联网公式只读取无需登录的公开文本与图片，不携带访问者请求头。首次请求和每次跳转均检查目标。
// 与系统地址表保持一致 https://www.iana.org/assignments/iana-ipv4-special-registry/
import { lookup } from "node:dns/promises";
import { request as http } from "node:http";
import { request as https } from "node:https";
import { Transform, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { BlockList, isIP } from "node:net";
import { createBrotliDecompress, createUnzip } from "node:zlib";

export const MAX_BYTES = 10 * 1024 * 1024;
const local = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 3],
]) local.addSubnet(network, prefix);

const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
for (const [network, prefix] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]]) {
  local.addSubnet(network, prefix, "ipv6");
}

export function publicAddress(address) {
  if (isIP(address) === 4) return !local.check(address, "ipv4");
  return isIP(address) === 6 && !address.includes("%") &&
    globalV6.check(address, "ipv6") && !local.check(address, "ipv6");
}

function target(value, base) {
  let url;
  try { url = new URL(value, base); } catch { throw new Error("#VALUE!"); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("#VALUE!");
  return url;
}

function connect(url, address, signal) {
  const family = isIP(address);
  // 保留网址中的主机名以校验证书。禁用连接复用和第二次解析，只连接已核对的地址。
  const request = url.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const req = request(url, {
      signal, agent: false, family, autoSelectFamily: false,
      lookup: (_host, _opts, done) => done(null, address, family),
      headers: { "user-agent": "PAC-Sheets/0.2 (+IMPORT functions)", accept: "*/*", "accept-encoding": "identity" },
    }, resolve);
    req.on("error", reject);
    req.end();
  });
}

async function read(response, signal, limitBytes) {
  const encoding = String(response.headers["content-encoding"] ?? "identity").toLowerCase();
  const decode = encoding === "br" ? [createBrotliDecompress()] : ["gzip", "deflate"].includes(encoding) ? [createUnzip()] : [];
  if (!decode.length && encoding !== "identity") throw new Error("#N/A");
  let raw = 0, size = 0;
  const chunks = [];
  const limit = new Transform({
    transform(chunk, _, done) {
      raw += chunk.length;
      if (raw > limitBytes) return done(new Error("#N/A"));
      done(null, chunk);
    },
  });
  await pipeline(response, limit, ...decode, new Writable({
    write(chunk, _, done) {
      size += chunk.length;
      if (size > limitBytes) return done(new Error("#N/A"));
      chunks.push(chunk);
      done();
    },
  }), { signal });
  return Buffer.concat(chunks, size);
}

async function addresses(host, dns, signal) {
  if (isIP(host)) return [{ address: host }];
  let cancel;
  const expired = new Promise((_, reject) => {
    cancel = () => reject(new Error("#N/A"));
    signal.addEventListener("abort", cancel, { once: true });
  });
  try {
    return await Promise.race([dns(host, { all: true }), expired]);
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

export async function fetchPublicText(value, { dns = lookup, get = connect, signal = AbortSignal.timeout(10000), limitBytes = MAX_BYTES } = {}) {
  let url = target(value);
  for (let step = 0; step <= 5; step++) {
    signal.throwIfAborted();
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const ips = await addresses(host, dns, signal);
    if (!ips.length || !ips.every((ip) => publicAddress(ip.address))) throw new Error("#REF!");
    const ip = ips.find((ip) => isIP(ip.address) === 4) ?? ips[0];
    const response = await get(url, ip.address, signal);
    try {
      const status = response.statusCode;
      if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
        const next = target(response.headers.location, url);
        if (url.protocol === "https:" && next.protocol !== "https:") throw new Error("#REF!");
        url = next;
        continue;
      }
      if (status < 200 || status >= 300 || Number(response.headers["content-length"]) > limitBytes) throw new Error("#N/A");
      const bytes = await read(response, signal, limitBytes);
      return { bytes, type: response.headers["content-type"] ?? "", tsv: /\.tsv$/i.test(url.pathname) };
    } finally {
      response.destroy();
    }
  }
  throw new Error("#N/A");
}
