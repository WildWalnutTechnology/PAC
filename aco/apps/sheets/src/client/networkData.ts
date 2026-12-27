import { ui } from "./i18n";
import { networkTouches } from "../shared/imports.js";
import { request } from "./api";
import type { Rect, Value } from "./types";

type Call = { fn: string; args: unknown[] };
export type NetworkOrigin = { sheet: string; cell: string; col: number; row: number; direct: boolean };
export type NetworkRef = Call & NetworkOrigin & { key: string };
type Result = { value: unknown; loading: boolean; at: number; cost: number; error?: string };
type Task = { call: Call; result: Result; refresh: boolean };
type Response = { results: unknown[]; timestamps?: number[]; costs?: number[] };
type Lookup = (calls: Call[], refresh: boolean, signal: AbortSignal) => Promise<Response>;
const keyFor = (call: Call) => JSON.stringify([call.fn, call.args]);
const MAX_COST = 48 * 1024 * 1024;
const load: Lookup = (calls, refresh, signal) =>
  request<Response>("api/net", { method: "POST", json: { calls, refresh }, signal });

const errorText = (code: unknown) => code === "#REF!" ? ui("仅支持可公开访问的网址") :
  code === "#VALUE!" ? ui("请检查网址、区域和查询参数") :
  code === "#NAME?" ? ui("无法识别函数") :
  ui("更新失败，请检查网络、网址及文件大小");

export class NetworkSources {
  refs: NetworkRef[] = [];
  private readonly results = new Map<string, Result>();
  private readonly queue = new Map<string, Task>();
  private active: AbortController | null = null;
  private pending: [string, Task][] = [];
  private cost = 0;
  revision = 0;
  private disposed = false;

  constructor(private readonly update: (changed: boolean) => void, private readonly lookup: Lookup = load) {}

  // 由求值器报告当前分支实际用到的公式，避免再次扫描整本表格或请求未命中的 IF 分支。
  capture(required: Map<string, NetworkRef>, fn: string, args: unknown[], origin: NetworkOrigin) {
    const key = keyFor({ fn, args });
    required.set(JSON.stringify([origin.sheet, origin.cell, key]), { ...origin, key, fn, args });
    return this.results.get(key)?.value ?? null;
  }

  sync(required: Map<string, NetworkRef>) {
    if (this.disposed) return;
    this.refs = [...required.values()];
    const live = new Set(this.refs.map((ref) => ref.key));
    for (const key of this.results.keys()) {
      if (live.has(key)) continue;
      this.cost -= this.results.get(key)!.cost;
      this.results.delete(key);
      this.queue.delete(key);
    }
    if (this.pending.length && this.pending.every(([key, task]) => this.results.get(key) !== task.result)) this.active?.abort();
    for (const ref of this.refs) {
      if (this.results.has(ref.key)) continue;
      this.enqueue(ref, false);
    }
    void this.drain();
  }

  status(key: string) {
    return this.results.get(key);
  }

  read = (fn: string, args: unknown[]) => this.results.get(keyFor({ fn, args }))?.value ?? null;

  ready(sheet: string, bounds: Rect, values: Record<string, Value>) {
    return this.refs.every((ref) => {
      if (ref.sheet !== sheet) return true;
      const result = this.results.get(ref.key);
      if (result && !result.loading && !result.error && values[ref.cell] !== "#SPILL!") return true;
      return !networkTouches(ref, bounds, result?.value);
    });
  }

  refresh(refs: NetworkRef[]) {
    if (this.disposed) return;
    for (const ref of refs) {
      if (!this.results.has(ref.key) || this.status(ref.key)?.loading) continue;
      this.enqueue(ref, true);
    }
    this.update(false);
    void this.drain();
  }

  private enqueue({ key, fn, args }: NetworkRef, refresh: boolean) {
    const previous = this.results.get(key);
    const result = { value: previous?.value ?? null, at: previous?.at ?? 0, cost: previous?.cost ?? 0, loading: true };
    this.results.set(key, result);
    this.queue.set(key, { call: { fn, args }, result, refresh });
  }

  private async drain() {
    if (this.active || this.disposed || !this.queue.size) return;
    try {
      while (!this.disposed && this.queue.size) {
        const batch: [string, Task][] = [];
        for (const pair of this.queue) {
          if (batch.length && batch[0][1].refresh !== pair[1].refresh) continue;
          batch.push(pair);
          this.queue.delete(pair[0]);
          if (batch.length >= 6) break;
        }
        this.pending = batch;
        const controller = this.active = new AbortController();
        const refresh = batch[0][1].refresh;
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60000)]);
        const response = await this.lookup(batch.map(([, task]) => task.call), refresh, signal).catch(() => null);
        this.pending = [];
        if (this.disposed) return;
        let changed = false;
        for (const [i, [key, task]] of batch.entries()) {
          const result = task.result;
          // 删除、撤销或换掉公式后，旧请求的回执不能写入新一轮计算。
          if (this.results.get(key) !== result) continue;
          const value = response?.results?.[i];
          if (value === null && i > 0) {
            this.queue.set(key, { ...task, refresh: false });
            continue;
          }
          result.loading = false;
          const cost = response?.costs?.[i] ?? 0;
          if (this.cost - result.cost + cost > MAX_COST) {
            result.error = ui("当前表格的网络数据过多，请缩小查询范围或将部分结果转为普通值");
            if (!result.at) result.value = "#N/A";
          } else if (!Array.isArray(value) || !value.length) {
            result.error = errorText(value);
            if (!result.at) result.value = typeof value === "string" ? value : "#N/A";
          } else {
            this.cost += cost - result.cost;
            result.cost = cost;
            result.value = value;
            result.at = response?.timestamps?.[i] || Date.now();
          }
          changed = true;
        }
        if (changed) {
          this.revision++;
          this.update(true);
        }
      }
    } finally {
      this.active = null;
    }
  }

  dispose() {
    this.disposed = true;
    this.active?.abort();
    this.queue.clear();
    this.results.clear();
    this.refs = [];
    this.pending = [];
    this.cost = 0;
  }
}
