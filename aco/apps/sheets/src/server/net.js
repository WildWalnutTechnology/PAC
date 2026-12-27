// 联网公式由编辑器、下载和 Agent 共用。同一公式并发时只读一次，手动更新跳过已完成的缓存。
import { Worker } from "node:worker_threads";
import { evaluateWorkbook, isFormulaCell } from "../shared/formula.js";
import { bitmapType, embeddedSize, MAX_WEB_IMAGE } from "../shared/imageSource.js";
import { fetchPublicText } from "./publicText.js";

const TTL_MS = 3600_000;
const LIMIT_BYTES = 24 * 1024 * 1024;
const SUPPORTED = new Set(["IMPORTDATA", "IMPORTFEED", "IMPORTHTML", "IMPORTXML", "IMAGE"]);

function fail(value) {
  return { value, bytes: 10, cost: 0, at: 0 };
}

// 响应头不能决定返回浏览器的类型。只输出能识别尺寸的位图，拒绝 HTML、SVG 与超大画布。
function webImage({ bytes }) {
  if (!bytes.length || bytes.length > MAX_WEB_IMAGE) return fail("#N/A");
  const mime = bitmapType(bytes.toString("latin1", 0, 12));
  if (!mime) return fail("#VALUE!");
  const src = "data:" + mime + ";base64," + bytes.toString("base64");
  const size = embeddedSize(src);
  if (!size || size.w * size.h > 24_000_000) return fail("#VALUE!");
  return { value: [[src]], bytes: src.length + 6, cost: src.length + 96 };
}

async function parse(source, fn, args) {
  const worker = new Worker(new URL("./netWorker.js", import.meta.url), {
    workerData: { source, fn, args },
    transferList: source.bytes.length >= 65536 ? [source.bytes.buffer] : [],
    resourceLimits: { maxOldGenerationSizeMb: 88, maxYoungGenerationSizeMb: 8 },
    execArgv: [],
  });
  const timer = setTimeout(() => void worker.terminate(), 8000);
  try {
    return await new Promise((resolve, reject) => {
      worker.once("message", resolve);
      worker.once("error", reject);
      worker.once("exit", () => reject(new Error("#N/A")));
    });
  } finally {
    clearTimeout(timer);
    await worker.terminate();
  }
}

export class NetworkTables {
  #cache = new Map();
  #reading = new Map();
  #bytes = 0;
  #queue = [];
  #active = 0;
  #starts = [];

  constructor(fetcher = fetchPublicText) {
    this.fetcher = fetcher;
  }

  #drop(key) {
    const old = this.#cache.get(key);
    if (old) this.#bytes -= old.cost;
    this.#cache.delete(key);
  }

  async #load(fn, args, key) {
    if (this.#active >= 2) await new Promise((resolve) => this.#queue.push(resolve));
    else this.#active++;
    try {
      const now = Date.now();
      while (this.#starts.length && now - this.#starts[0] >= 60000) this.#starts.shift();
      if (this.#starts.length >= 1000) return fail("#N/A");
      this.#starts.push(now);
      const image = fn === "IMAGE";
      const source = await this.fetcher(args[0], image ? { limitBytes: MAX_WEB_IMAGE } : {});
      const { value, bytes, cost } = image ? webImage(source) : await parse(source, fn, args);
      if (!Array.isArray(value)) return fail(value);
      const result = { value, bytes, cost, at: Date.now() };
      this.#drop(key);
      while (this.#cache.size && (this.#bytes + cost > LIMIT_BYTES || this.#cache.size >= 512)) {
        this.#drop(this.#cache.keys().next().value);
      }
      this.#cache.set(key, result);
      this.#bytes += cost;
      return result;
    } catch (error) {
      return fail(["#REF!", "#VALUE!"].includes(error.message) ? error.message : "#N/A");
    } finally {
      const next = this.#queue.shift();
      if (next) next();
      else this.#active--;
    }
  }

  peek(fn, args) {
    const hit = this.#cache.get(JSON.stringify([fn, args]));
    return hit && Date.now() - hit.at < TTL_MS ? hit : null;
  }

  async read(fn, args, refresh = false) {
    if (!SUPPORTED.has(fn)) return fail("#NAME?");
    if (!Array.isArray(args) || args.length > 4 || typeof args[0] !== "string" ||
        args.some((v) => v != null && !["number", "string", "boolean"].includes(typeof v))) return fail("#VALUE!");
    const key = JSON.stringify([fn, args]);
    if (key.length > 16384) return fail("#VALUE!");
    const pending = this.#reading.get(key);
    if (pending) return pending;
    const hit = this.#cache.get(key);
    if ((!refresh || fn === "IMAGE") && hit && Date.now() - hit.at < TTL_MS) return hit;
    if (this.#queue.length >= 100) return fail("#N/A");
    const result = this.#load(fn, args, key).finally(() => this.#reading.delete(key));
    this.#reading.set(key, result);
    return result;
  }
}

const tables = new NetworkTables();

// 保存透视表时持有工作簿写锁，只允许同步取得已加载的数据。
export const cachedNetFetch = (fn, args) => tables.peek(fn, args)?.value ?? null;

// 单个调用仍受其自身的读入和解析时限控制。排队时不能让一次导出等待整本工作簿的所有网址。
async function readUntil(service, calls, refresh, until) {
  const left = until - Date.now();
  if (left <= 0) return calls.map(() => fail("#N/A"));
  let timer;
  try {
    return await Promise.race([
      Promise.all(calls.map((c) => service.read(c?.fn, c?.args, refresh))),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(calls.map(() => fail("#N/A"))), left);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function networkBatch(calls, refresh = false, service = tables) {
  const results = [], timestamps = [], costs = [];
  const until = Date.now() + 55000;
  let bytes = 0;
  for (let i = 0; i < calls.length; i += 2) {
    const pair = await readUntil(service, calls.slice(i, i + 2), refresh, until);
    for (const item of pair) {
      // 剩余调用由客户端分批取回。null 与公式自身的 #N/A 区分开。
      if (bytes + item.bytes > LIMIT_BYTES) {
        results.push(null);
        timestamps.push(0);
        costs.push(0);
      } else {
        bytes += item.bytes;
        results.push(item.value);
        timestamps.push(item.at);
        costs.push(item.cost);
      }
    }
  }
  return { results, timestamps, costs };
}

/** 仅为当前分支确实执行的字面量公式取数。导出和 Agent 与编辑器共用求值规则。 */
export async function prepareNet(doc, netCalls, service = tables, opts = {}) {
  const results = new Map();
  const netFetch = (fn, args) => results.get(JSON.stringify([fn, args])) ?? null;
  if (typeof netCalls !== "function" || !doc.sheets?.some((sheet) => Object.keys(sheet.cells ?? {}).some((ref) => {
    const raw = sheet.cells[ref];
    return isFormulaCell(raw, sheet.styles?.[ref]) && /IMPORT(DATA|FEED|HTML|XML)/i.test(raw) && netCalls(raw).length;
  }))) return { netFetch };

  const until = Date.now() + 20000;
  let cost = 0;
  const now = new Date();
  // 首轮取回的值可以使另一条 IF 分支生效。逐轮补齐有依赖的调用，限制深度和总开销。
  for (let depth = 0; depth < 5 && Date.now() < until; depth++) {
    const needed = new Map();
    evaluateWorkbook(doc.sheets, {
      now, importRange: opts.importRange,
      netFetch(fn, args) {
        const key = JSON.stringify([fn, args]);
        if (!results.has(key) && needed.size + results.size < 1000) needed.set(key, { fn, args, key });
        return results.get(key) ?? null;
      },
    });
    if (!needed.size) break;
    const calls = [...needed.values()];
    for (let i = 0; i < calls.length && Date.now() < until; i += 2) {
      const pair = await readUntil(service, calls.slice(i, i + 2), false, until);
      for (const [j, item] of pair.entries()) {
        const { key } = calls[i + j];
        const used = item.cost ?? item.bytes;
        if (cost + used <= LIMIT_BYTES) {
          cost += used;
          results.set(key, item.value);
        } else results.set(key, "#N/A");
      }
    }
  }
  return { netFetch, now };
}
