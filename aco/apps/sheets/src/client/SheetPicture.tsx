import { ui } from "./i18n";
import { useLayoutEffect, useRef, type ImgHTMLAttributes } from "react";
import { embeddedFormat, imageSource } from "../shared/imageSource.js";
import { request } from "./api";

// 公开图片只由服务端校验、取回。地址放在 POST 请求体，避免出现在网关路径和浏览器历史中。
const pending = new Map<string, Promise<string>>();
const cache = new Map<string, { src: string; until: number }>();
const queue: (() => void)[] = [];
let bytes = 0, active = 0;

async function download(url: string) {
  if (active >= 4) await new Promise<void>((resolve) => queue.push(resolve));
  else active++;
  try {
    const { results } = await request("api/net", {
      method: "POST", json: { calls: [{ fn: "IMAGE", args: [url] }] },
      signal: AbortSignal.timeout(20000),
    });
    const src = results?.[0]?.[0]?.[0];
    if (typeof src !== "string" || !embeddedFormat(src)) throw new Error(ui("图片不可用，请检查公开地址、格式和大小"));
    while (cache.size && (bytes + src.length > 24 * 1024 * 1024 || cache.size >= 256)) {
      const first = cache.keys().next().value!;
      bytes -= cache.get(first)!.src.length;
      cache.delete(first);
    }
    cache.set(url, { src, until: Date.now() + 3600_000 });
    bytes += src.length;
    return src;
  } finally {
    const next = queue.shift();
    if (next) next();
    else active--;
  }
}

export async function resolvePicture(url: string): Promise<string> {
  if (embeddedFormat(url)) return url;
  if (!imageSource(url)) throw new Error(ui("图片地址无效"));
  const found = cache.get(url);
  if (found) {
    if (found.until > Date.now()) return found.src;
    cache.delete(url);
    bytes -= found.src.length;
  }
  const current = pending.get(url);
  if (current) return current;
  if (queue.length >= 512) throw new Error(ui("同时加载的图片过多，请稍后重试"));
  const promise = download(url).finally(() => pending.delete(url));
  pending.set(url, promise);
  return promise;
}

const loading = new WeakMap<HTMLImageElement, Promise<void>>();

export async function decodePicture(img: HTMLImageElement) {
  await loading.get(img);
  await img.decode();
}

// 直接放置内嵌图片。网络图片等待同一份数据，打印时也要等到 src 已设置才开始解码。
export function SheetPicture({ src, ...props }: ImgHTMLAttributes<HTMLImageElement>) {
  const ref = useRef<HTMLImageElement>(null);
  const remote = !!src && !embeddedFormat(src);
  useLayoutEffect(() => {
    const img = ref.current;
    if (!img || !remote || !src) return;
    let disposed = false;
    const set = (value: string) => { if (!disposed) img.src = value; };
    const task = resolvePicture(src).then(set, () => set("data:,"));
    loading.set(img, task);
    return () => {
      disposed = true;
      loading.delete(img);
    };
  }, [remote, src]);
  return <img key={remote ? src : "local"} {...props} ref={ref} src={remote ? undefined : src} />;
}
