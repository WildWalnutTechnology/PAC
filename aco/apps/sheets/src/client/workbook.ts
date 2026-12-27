import { ui, sheetError } from "./i18n";
// 工作簿控制器：本地先改（乐观更新）→ 按顺序把操作发给服务端 → 冲突时拿最新版本重放。
// 撤销/重做只还原本人的变更。重放时再次校验目标，避免覆盖协作编辑。

import { evaluateWorkbook, isError, parseRange, parseRef, refName } from "../shared/formula.js";
import { externalLink, fromOfficeLocation, linkPosition } from "../shared/links.js";
import { type FormulaIssue, formulaIssues, type FormulaImage, formulaImages, formulaLinks } from "./formulaFeedback";
import { NetworkSources, type NetworkRef, type NetworkOrigin } from "./networkData";
import { applyOp, MAX_COLS, MAX_ROWS, normalizeWorkbook, sheetById, uid, workbookTag } from "../shared/model.js";
import { IMPORT_NOT_MODIFIED, importId, importRefs, importsReady, prepareImports, readImported } from "../shared/imports.js";
import { HttpError, request, subscribe } from "./api";
import { isLeaving } from "./pageActivity";
import { isVersion, type SavedVersion } from "./versions";
import { captureHistory, matchesHistory } from "../shared/history.js";
import { editBytes, MAX_OPS_BYTES } from "../shared/editSize.js";
import type { computePivot } from "../shared/pivot.js";
import { cellInfo, literalCell, plainValues, reusePlainCells } from "./cellData";
import { PendingStore, type LocalRecord } from "./pendingStore";
import { getVisitor, loadMe } from "./Mention";
import type { CommentNotice, Op, Presence, Rect, Selection, Sheet, Value, Workbook } from "./types";

type HistoryChange = { undo: Op[]; redo: Op[]; constraints: { id: string; locks: unknown[] }[] };
type UndoEntry = HistoryChange & { selection?: Selection; sheetId?: string; label?: string };
type Batch = { ops: Op[]; entry?: UndoEntry; direction?: "undo" | "redo" | "guarded"; bytes?: number; replacement?: UndoEntry; uncertain?: boolean };
type PivotResult = ReturnType<typeof computePivot>;
type Receipt = Pick<Workbook, "version" | "updatedAt" | "updatedBy"> & { pivotResults?: PivotResult[] };
const writesPivot = (op: Op) => op.type === "pivot" && op.pivot !== null;
const staleHistory = ui("内容或权限已变化，已跳过这次撤销或重做，保留当前内容");

export type SaveState = "saved" | "saving" | "offline" | "error";
export type RuleEvaluator = (sheet: string, formula: string, col: number, row: number) => boolean;

export const clientId = Math.random().toString(36).slice(2, 10);

export function loadImportSource(id: string, signal: AbortSignal, version?: number) {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) return Promise.reject(new Error(ui("无效的源表格 ID")));
  const headers: Record<string, string> = version === undefined ? {} : { "If-None-Match": `"${id}-${version}"` };
  return request<Workbook>(`api/workbooks/${id}/source`, { signal, headers });
}

function clone<T>(x: T): T {
  return typeof structuredClone === "function" ? structuredClone(x) : JSON.parse(JSON.stringify(x));
}

// 这些操作只替换工作表上的少数字段。结构变化、合并和跨表引用调整仍在完整副本上执行。
const isolatedOps = new Set(["setCells", "setStyle", "border", "grow", "freeze", "filter", "filterCriteria", "filterView", "resize", "condFormat", "validation", "restoreRules", "image"]);
const replayable = new Set(["setCells", "setStyle", "border", "resize", "freeze", "grow"]);
export function draftForOps(doc: Workbook, ops: Op[]): Workbook {
  if (!ops.every((op) => isolatedOps.has(op.type) || (op.type === "clear" && (op.what ?? "content") === "content"))) return clone(doc);
  const drafts = new Map<Sheet, Sheet>();
  const plain = ops.every((op) => op.type !== "setCells" || plainValues(op.cells));
  for (const op of ops) {
    const sheet: Sheet = sheetById(doc, op.sheet);
    const draft = drafts.get(sheet) ?? { ...sheet };
    drafts.set(sheet, draft);
    const writeValues = op.type === "clear" || (op.type === "setCells" && Object.keys(op.cells ?? {}).length > 0);
    const writeStyles = op.type === "setStyle" || op.type === "border" || (op.type === "setCells" && Object.keys(op.styles ?? {}).length > 0);
    if (writeValues && draft.cells === sheet.cells) {
      draft.cells = { ...sheet.cells };
      if (plain) reusePlainCells(sheet.cells, draft.cells);
    }
    if (writeStyles && draft.styles === sheet.styles) draft.styles = { ...sheet.styles };
    if (op.type === "image" && draft.images === sheet.images) draft.images = [...sheet.images];
    if (op.type === "condFormat" && draft.condFormats === sheet.condFormats) draft.condFormats = [...sheet.condFormats];
    if (op.type === "validation" && draft.validations === sheet.validations) draft.validations = [...sheet.validations];
    if (op.type === "resize") {
      const field = op.axis === "row" ? "rowHeights" : "colWidths";
      if (draft[field] === sheet[field]) draft[field] = { ...sheet[field] };
    }
    if (op.type === "filterView" && draft.filterViews === sheet.filterViews) draft.filterViews = [...sheet.filterViews];
  }
  return { ...doc, sheets: doc.sheets.map((s) => drafts.get(s) ?? s) };
}

export class WorkbookController {
  id: string;
  base!: Workbook;
  doc!: Workbook;
  pending: Batch[] = [];
  inflight: Batch[] | null = null;
  values: Record<string, Record<string, Value>> = {};
  undoStack: UndoEntry[] = [];
  redoStack: UndoEntry[] = [];
  saveState: SaveState = "saved";
  backupState: "empty" | "writing" | "stored" | "failed" = "empty";
  private storage: PendingStore | null = null;
  private lastBackup: Promise<void> = Promise.resolve();
  localRecords: string[] = [];
  private unsavedRecords = new Map<string, LocalRecord>();
  connected = false;
  presence: Presence[] = [];
  lastRemote: { by?: string; at: number } | null = null;
  private listeners = new Set<() => void>();
  protected unsub: (() => void) | null = null;
  private refreshQueued = false;
  private confirmedVersion = 0;
  private readingConfirmed = false;
  protected disposed = false;
  private recoveryMessage = "";
  private computeDirty = true;
  onRemoteChange?: () => void;
  onReminder?: (evt: any) => void;
  onCommentNotice?: (evt: CommentNotice) => void;
  /** 只读（查看历史版本时） */
  get readOnly() { return !!this.versionId; }
  /** 从公开链接打开，没有账号，也看不到其他表格 */
  get isPublic() { return false; }
  versionName = "";
  versionsEpoch = 0;

  constructor(id: string, readonly versionId = "") {
    this.id = id;
  }

  async load() {
    const [doc, visitor] = await Promise.all([request<Workbook>(`api/workbooks/${this.id}`), loadMe(true)]);
    if (this.disposed) return this;
    // GET 已补齐旧字段和工作表边界。首次编辑前复用服务端内容，后续通过 draftForOps 写时复制。
    this.base = doc;
    this.doc = this.base;
    try {
      if (visitor === undefined) throw new Error(ui("未能核对当前账号"));
      this.storage = await PendingStore.open(this.id, visitor);
      if (this.disposed) { this.storage.close(); return this; }
      this.localRecords = await this.storage.recordKeys();
      await this.restorePending();
    } catch {
      this.recoveryMessage = visitor === undefined ? ui("未能核对当前账号，本机备份已暂停。请联网后重新打开。")
        : ui("无法读取本机的待保存编辑。请检查浏览器存储权限。");
      this.storage?.close();
      this.storage = null;
    }
    if (this.disposed) return this;
    window.addEventListener("online", this.retryNow);
    window.addEventListener("beforeunload", this.warnOnExit);
    if (this.pending.length) {
      this.saveState = "saving";
      setTimeout(() => void this.flush(), 0);
    }
    if (this.computeDirty) this.recompute();
    this.unsub = subscribe(
      this.id,
      {
        change: (evt) => this.remoteChange(evt),
        versions: () => { this.versionsEpoch++; this.emit(); },
        reminder: (evt) => this.onReminder?.(evt),
        commentNotice: (evt) => this.onCommentNotice?.(evt),
        presence: (evt) => {
          this.presence = (evt.users ?? []).filter((u: Presence) => u.clientId !== clientId);
          this.emit();
        },
      },
      (ok) => {
        this.connected = ok;
        if (ok) { this.versionsEpoch++; this.refresh(); }
        this.emit();
      },
    );
    // 个人访问时间单独保存，不应阻塞首次输入或延迟编辑提交。
    if (visitor?.kind === "user" && !isLeaving()) {
      void request(`api/workbooks/${this.id}/view`, { method: "POST", signal: AbortSignal.timeout(5000) }).catch(() => {});
    }
    return this;
  }

  dispose() {
    this.disposed = true;
    clearTimeout(this.presenceTimer);
    clearTimeout(this.importTimer);
    this.network.dispose();
    clearTimeout(this.retryTimer);
    this.importRequest?.abort();
    this.unsub?.();
    if (typeof window !== "undefined") {
      window.removeEventListener("online", this.retryNow);
      window.removeEventListener("beforeunload", this.warnOnExit);
    }
    if (this.storage) {
      const store = this.storage;
      this.storage = null;
      void this.lastBackup.finally(() => store.close());
    }
    if (this.readOnly || !this.base) return;
    navigator.sendBeacon?.(
      new URL(`api/workbooks/${this.id}/presence`, document.baseURI).toString(),
      new Blob([JSON.stringify({ clientId, leave: true })], { type: "application/json" }),
    );
  }

  subscribe(fn: () => void) {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }

  takeRecoveryMessage() {
    const message = this.recoveryMessage;
    this.recoveryMessage = "";
    return message;
  }

  emit() {
    for (const fn of this.listeners) fn();
  }

  // ------------------------------------------------------------ 计算值

  /** 跨表引用的其他表格（id → 算好的值） */
  imports = new Map<string, any>();
  private spillEnds = new WeakMap<Record<string, Value>, Map<string, string>>();
  private ruleReaders = new WeakMap<Record<string, Value>, RuleEvaluator>();

  rulesFor(values: Record<string, Value>) {
    return this.ruleReaders.get(values);
  }
  private expanded = new WeakMap<Record<string, Value>, Sheet>();
  private importErrors = new Map<string, string>();
  private importTimer: any = null;
  private importRequest: AbortController | null = null;
  private importSources = "";
  private refreshedPivot: { version: number; sheets: Set<string>; imports: Map<string, unknown>; network: number } | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;

  // 初次加载或来源不可访问时，不用暂时的 #REF! 结果改写共享透视表或下拉选项。
  sourceReady(sheet: Sheet, area: Rect) {
    if (!this.network.ready(sheet.id, area, this.valuesOf(sheet.id))) return false;
    if (!cellInfo(sheet.cells).usesImports) return true;
    return importsReady(sheet, area, this.valuesOf(sheet.id), this.imports);
  }

  canRefreshPivot(sheet: string) {
    if (this.confirmedVersion) return false;
    const last = this.refreshedPivot;
    return !(last && last.sheets.has(sheet) && last.version === this.doc.version &&
      last.imports === this.imports && last.network === this.network.revision);
  }

  // NOW / RAND 在每个窗口内结果都可能不同。自己或协作者刚完成的计算不能再触发相互刷新。
  private markPivotRefresh(version: number, ops: Op[]) {
    if (!ops?.length || !ops.every((op) => op.type === "addSheet" || op.type === "pivot")) return;
    const sheets = new Set<string>();
    for (const op of ops) if (op.type === "pivot" && op.pivot !== null && op.sheet) sheets.add(op.sheet);
    if (sheets.size) this.refreshedPivot = { version, sheets, imports: this.imports, network: this.network.revision };
  }

  private syncImportSources() {
    // 历史版本保存的是公式，与导出时一样，跨表引用仍按当前源表权限计算。
    if (this.disposed) return;
    const sheets = this.doc.sheets.filter((s) => cellInfo(s.cells).usesImports);
    const ids = new Set(importRefs({ sheets }).map((ref) => ref.id).filter((id) => id !== this.id && /^[a-zA-Z0-9_-]{1,128}$/.test(id)));
    const sources = [...ids].sort().join("\n");
    if (sources === this.importSources) return;
    this.importSources = sources;
    this.importRequest?.abort();
    clearTimeout(this.importTimer);
    this.importErrors.clear();
    if (sources) void this.loadImports();
    else this.imports.clear();
  }

  importError(id: string) {
    if (id === this.id) return ui("无法引用当前表格，请直接引用工作表");
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) return ui("源表格链接或 ID 无效");
    return this.importErrors.get(id) ?? (this.imports.get(id) === null ? ui("无法读取源表格") : "");
  }

  spillsFor(values: Record<string, Value>) {
    return this.spillEnds.get(values);
  }

  /** 只固化这条公式实际展开的值，不能扫描或覆盖相邻公式的溢出区。 */
  importSnapshot(sheetId: string, anchor: string) {
    const values = this.valuesOf(sheetId);
    const end = this.spillsFor(values)?.get(anchor) ?? anchor;
    const b = parseRange(anchor + ":" + end);
    if (b.r1 >= MAX_ROWS || b.c1 >= MAX_COLS) throw new Error(ui("引用范围超出工作表上限，请缩小范围后再断开"));
    const cells: Record<string, Value> = {};
    for (let r = b.r0; r <= b.r1; r++) for (let c = b.c0; c <= b.c1; c++) {
      const ref = refName(c, r);
      const v = values[ref];
      if (v == null || isError(v)) throw new Error(ui("{0} 尚未得到有效结果，请检查引用，原公式已保留", ref));
      cells[ref] = literalCell(v);
    }
    return cells;
  }

  async loadImports() {
    if (this.disposed || !this.importSources) return false;
    clearTimeout(this.importTimer);
    this.importRequest?.abort();
    const controller = new AbortController();
    this.importRequest = controller;
    const cache = new Map<string, any>();
    const errors = new Map<string, string>();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]);
    await prepareImports(this.doc, async (id: string, version?: number) => {
      if (controller.signal.aborted || id === this.id) return null;
      try {
        return await loadImportSource(id, signal, version);
      } catch (error) {
        if (version !== undefined && error instanceof HttpError && error.status === 304) return IMPORT_NOT_MODIFIED;
        errors.set(id, error instanceof HttpError ? error.message : ui("未能读取源表格，请检查网络后重试"));
        return null;
      }
    }, cache, 0, this.imports);
    if (controller.signal.aborted || this.disposed) return false;
    const changed = this.imports.size !== cache.size || [...cache].some(([id, source]) =>
      source !== this.imports.get(id) || errors.get(id) !== this.importErrors.get(id));
    if (changed) {
      this.imports = cache;
      this.importErrors = errors;
      this.recompute();
      this.emit();
    }
    clearTimeout(this.importTimer);
    this.importTimer = setTimeout(() => void this.loadImports(), 10000);
    return true;
  }

  readonly network = new NetworkSources((changed) => {
    if (this.disposed) return;
    if (changed) this.recompute();
    this.emit();
  });

  recompute() {
    this.syncImportSources();
    const required = new Map<string, NetworkRef>();
    this.values = this.calculate(this.doc.sheets, required);
    if (!this.readOnly) this.network.sync(required);
    this.computeDirty = false;
  }

  // 临时筛选只改变本窗口的展示值。透视表和数据验证等写回操作仍使用共享工作簿的计算值。
  valuesForView(sheetId: string, filters: ReadonlyMap<string, NonNullable<Sheet["filter"]>>, view: Sheet["filter"]) {
    if ((!view && !filters.size) || !this.doc.sheets.some((s) => cellInfo(s.cells).usesVisibility)) return this.valuesOf(sheetId);
    const sheets = this.doc.sheets.map((s) => {
      const local = filters.get(s.id);
      const filter = s.id === sheetId && view ? view : this.readOnly || local?.range === s.filter?.range ? local : null;
      return filter ? { ...s, filter } : s;
    });
    return this.calculate(sheets)[sheetId] ?? {};
  }

  private calculate(sheets: Sheet[], required?: Map<string, NetworkRef>): Record<string, Record<string, Value>> {
    // 任一工作表有公式时仍完整计算，避免遗漏跨表依赖、溢出范围或易变函数。
    const needsRules = sheets.some((s) => s.condFormats.some((f) => f.rule?.kind === "formula"));
    if (!needsRules && sheets.every((s) => cellInfo(s.cells).literal)) {
      return Object.fromEntries(sheets.map((s) => [s.id, s.cells]));
    }
    const importRange = (id: string, range: string) => readImported(this.imports.get(importId(id)), range);
    const netFetch = (fn: string, args: unknown[], origin: NetworkOrigin) =>
      required ? this.network.capture(required, fn, args, origin) : this.network.read(fn, args);
    const bounds = new Map<string, Map<string, string>>();
    const issues = new Map<string, Map<string, FormulaIssue>>();
    const images = new Map<string, Map<string, FormulaImage>>();
    const links = new Map<string, Map<string, string>>();
    const byId = new Map(sheets.map((s) => [s.id, s]));
    const onHyperlink = (id: string, ref: string, url: string) => {
      const sheet = byId.get(id);
      if (!sheet) return;
      const link = externalLink(url) || (linkPosition(url) ? url : url.startsWith("#") && fromOfficeLocation(sheets, sheet, url));
      if (!link) return;
      if (!links.has(id)) links.set(id, new Map());
      links.get(id)!.set(ref, link);
    };
    const onImage = (id: string, ref: string, image: FormulaImage) => {
      if (!images.has(id)) images.set(id, new Map());
      images.get(id)!.set(ref, image);
    };
    const onFormulaError = (id: string, ref: string, issue: FormulaIssue) => {
      if (!issues.has(id)) issues.set(id, new Map());
      issues.get(id)!.set(ref, issue);
    };
    const onSpill = (id: string, ref: string, end: string) => {
      if (!bounds.has(id)) bounds.set(id, new Map());
      bounds.get(id)!.set(ref, end);
    };
    let reader: RuleEvaluator | undefined;
    const onRules = needsRules ? (test: RuleEvaluator) => { reader = test; } : undefined;
    const { values, spills } = evaluateWorkbook(sheets, { importRange, netFetch, onSpill, onRules, onFormulaError, onImage, onHyperlink });
    const out: Record<string, Record<string, Value>> = {};
    for (const s of sheets) {
      out[s.id] = { ...(spills[s.name] ?? {}), ...(values[s.name] ?? {}) };
      if (reader) this.ruleReaders.set(out[s.id], reader);
      const errors = issues.get(s.id);
      if (errors) formulaIssues.set(out[s.id], errors);
      const targets = links.get(s.id);
      if (targets) formulaLinks.set(out[s.id], targets);
      const pictures = images.get(s.id);
      if (pictures) formulaImages.set(out[s.id], pictures);
      const ranges = bounds.get(s.id);
      if (ranges) {
        this.spillEnds.set(out[s.id], ranges);
        // 数组可以超出默认的 200 行。只扩展当前显示区域，重算和查看数据不向共享表写入 grow。
        let { rows, cols } = s;
        for (const end of ranges.values()) {
          const { col, row } = parseRef(end);
          rows = Math.max(rows, Math.min(MAX_ROWS, row + 1));
          cols = Math.max(cols, Math.min(MAX_COLS, col + 1));
        }
        if (rows !== s.rows || cols !== s.cols) this.expanded.set(out[s.id], { ...s, rows, cols });
      }
    }
    return out;
  }

  valuesOf(sheetId: string) {
    if (this.computeDirty) this.recompute();
    return this.values[sheetId] ?? {};
  }

  sheet(id: string): Sheet | undefined {
    return this.doc.sheets.find((s) => s.id === id);
  }

  displaySheet(id: string): Sheet | undefined {
    return this.expanded.get(this.valuesOf(id)) ?? this.sheet(id);
  }

  private applyLocal(doc: Workbook, ops: Op[], committed?: PivotResult[]) {
    let index = 0;
    const ctx = {
      now: new Date().toISOString(), visitor: getVisitor(),
      committedPivot: committed ? () => committed[index++] : undefined,
      netFetch: this.network.read,
      importSources: this.imports,
      importRange: (id: string, range: string) => readImported(this.imports.get(importId(id)), range),
    };
    for (const op of ops) applyOp(doc, op, ctx);
  }

  // ------------------------------------------------------------ 编辑

  /**
   * 执行一组操作（一次用户动作）。返回 false 表示操作本地就失败了（例如重名）。
   */
  dispatch(ops: Op[], opts: { undoable?: boolean; selection?: Selection; sheetId?: string; label?: string; requireUnchanged?: boolean } = {}) {
    if (!ops.length) return true;
    if (this.readOnly) throw new Error(this.isPublic ? ui("公开链接只能查看") : ui("正在查看历史版本，只能阅读。点「回到源文档」继续编辑"));
    // 本地、服务端和冲突重放必须使用相同的验证规则 ID，避免刷新后无法撤销或修改规则。
    ops = ops.map((op) => op.type === "validation" && op.rule && !op.id && !op.ids ? { ...op, id: uid("v") } : op);
    const batch: Batch = { ops, bytes: editBytes(ops) };
    const trial = draftForOps(this.doc, ops);
    this.applyLocal(trial, ops);
    // 标题、收藏和权限不进撤销栈，但重连时仍须核对，避免写回已被其他窗口修改的权限。
    if (opts.undoable !== false || opts.requireUnchanged || ops.some((op) => ["title", "star", "settings"].includes(op.type))) {
      const change: HistoryChange = captureHistory(this.doc, trial, ops, opts.requireUnchanged);
      if (opts.requireUnchanged && !change.undo.length) return true;
      if (change.undo.length) {
        batch.entry = { ...change, selection: opts.selection, sheetId: opts.sheetId, label: opts.label };
        if (opts.requireUnchanged || this.saveState === "offline" || this.confirmedVersion || opts.undoable === false) batch.direction = "guarded";
        if (opts.undoable !== false) {
          this.undoStack.push(batch.entry);
          if (this.undoStack.length > 200) this.undoStack.shift();
          this.redoStack = [];
        }
      }
    }
    this.doc = trial;
    this.computeDirty = true;
    this.recompute();
    this.pending.push(batch);
    this.emit();
    void this.flush();
    return true;
  }

  undo(redo = false) {
    if (this.readOnly) return null;
    const from = redo ? this.redoStack : this.undoStack;
    const to = redo ? this.undoStack : this.redoStack;
    const entry = from.pop();
    if (!entry) return null;
    if (!matchesHistory(this.doc, redo ? entry.undo : entry.redo, entry.constraints)) {
      this.onError?.(staleHistory);
      this.emit();
      return null;
    }
    const direction = redo ? "redo" : "undo";
    const ops = entry[direction];
    const trial = draftForOps(this.doc, ops);
    let bytes: number;
    try {
      bytes = editBytes(ops);
      this.applyLocal(trial, ops);
    } catch (e) {
      this.onError?.(e instanceof Error ? sheetError(e.message) : staleHistory);
      this.emit();
      return null;
    }
    this.doc = trial;
    this.computeDirty = true;
    this.recompute();
    to.push(entry);
    this.pending.push({ ops, entry, direction, bytes });
    this.emit();
    void this.flush();
    return entry;
  }

  inflightCount() {
    return (this.inflight?.length ?? 0) + this.pending.length;
  }

  get canUndo() {
    return this.undoStack.length > 0;
  }

  // 调整填充/粘贴方式时，队列分别校验两次操作，用户只需撤销一次。
  // 填充写入相同地址，转置粘贴可能改变形状，需要从原始目标表重新计算差异。
  combineEdits(previous: UndoEntry, paste?: { initial: Sheet; ops: Op[] }) {
    const last = this.undoStack.at(-1);
    if (this.undoStack.at(-2) !== previous || !last || last.sheetId !== previous.sheetId ||
        previous.label !== last.label) return;
    const snapshot = paste ? captureHistory({ ...this.doc, sheets: [paste.initial] }, this.doc, paste.ops) : { undo: previous.undo };
    const combined = { ...last, ...snapshot, selection: previous.selection };
    this.undoStack.splice(-2, 2, combined);
    if (!combined.undo.length) this.undoStack.pop();
    const batch = this.pending.at(-1) ?? this.inflight?.at(-1);
    if (batch?.entry === last) batch.replacement = combined;
  }
  get canRedo() {
    return this.redoStack.length > 0;
  }

  // ------------------------------------------------------------ 同步

  private safeToLeave() {
    return !this.unsavedRecords.size && (!this.inflightCount() || this.backupState === "stored");
  }

  private warnOnExit = (e: BeforeUnloadEvent) => {
    if (this.safeToLeave()) return;
    e.preventDefault();
    e.returnValue = true;
  };

  retryNow = () => {
    if (this.disposed || (!this.pending.length && !this.unsavedRecords.size && !this.confirmedVersion)) return;
    clearTimeout(this.retryTimer);
    void this.flush();
    this.emit();
  };

  async canLeave() {
    if (this.safeToLeave()) return true;
    // 刚从输入框提交时，服务端保存和本机备份并行。任意一边先成功就可安全离开。
    // 两者都未确认时再询问，避免存储被禁用时每次正常保存都误报。
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        unsubscribe();
        resolve();
      };
      const check = () => {
        if (this.safeToLeave() || (!this.inflight && this.backupState !== "writing")) finish();
      };
      const timer = setTimeout(finish, 1500);
      const unsubscribe = this.subscribe(check);
      void this.lastBackup.then(check);
    });
    return this.safeToLeave();
  }

  get recordBackupFailed() {
    return this.unsavedRecords.size > 0 && this.backupState === "failed";
  }

  get recordSaving() {
    return this.unsavedRecords.size > 0 && this.backupState === "writing";
  }

  get canRetryBackup() {
    return this.recordBackupFailed && !!this.storage;
  }

  private keepLocal(ops: Op[], reason: string, label?: string) {
    if (!ops.length) return;
    const at = Date.now(), id = at + "-" + uid("r");
    this.unsavedRecords.set(id, { at, ops, reason, label });
    this.localRecords = [id, ...this.localRecords];
  }

  async readLocal(id: string) {
    if (!this.localRecords.includes(id)) return null;
    return this.unsavedRecords.get(id) ?? await this.storage?.record(id) ?? null;
  }

  async discardLocal(id: string) {
    if (!this.localRecords.includes(id)) return;
    await this.lastBackup;
    const copy = this.unsavedRecords.get(id);
    this.unsavedRecords.delete(id);
    try {
      await this.storage?.removeRecord(id);
    } catch (e) {
      if (copy) this.unsavedRecords.set(id, copy);
      throw e;
    }
    this.localRecords = this.localRecords.filter((v) => v !== id);
    // 如果上次冲突备份时空间不足，磁盘上可能还留着旧的待提交队列。
    if (copy) this.persistPending();
    this.emit();
  }

  private persistPending() {
    if (this.disposed) return;
    const all = [...(this.inflight ?? []), ...this.pending].map(({ ops, direction, entry }) => {
      if (!entry) return { ops };
      const { undo, redo, constraints } = entry;
      return { ops, direction: direction ?? "guarded", entry: { undo, redo, constraints, label: entry.label } };
    });
    const records = new Map(this.unsavedRecords);
    if (!this.storage) {
      this.backupState = all.length || records.size ? "failed" : "empty";
      return;
    }
    if (all.length || records.size) this.backupState = "writing";
    // IndexedDB 事务按创建顺序提交。较早的回调不应把后一次编辑标为已备份。
    const saving = this.storage.write(all, records).then(
      () => {
        for (const key of records.keys()) this.unsavedRecords.delete(key);
        if (saving !== this.lastBackup) return;
        this.backupState = all.length ? "stored" : "empty";
        if (this.saveState === "offline" || records.size) this.emit();
      },
      () => {
        if (saving !== this.lastBackup) return;
        this.backupState = "failed";
        this.emit();
      },
    );
    this.lastBackup = saving;
  }

  private async restorePending() {
    const store = this.storage!;
    const saved = await store.read();
    if (!saved || this.disposed) return;
    if (!Array.isArray(saved)) throw new Error(ui("本机备份格式不正确"));
    const batches = saved as (Batch | Op[] | (HistoryChange & { direction: "undo" | "redo" | "guarded" }))[];
    // 完整校验后才接管队列。格式损坏时保留原始内容，不发出部分操作。
    const parsed: Batch[] = batches.map((b) => {
      if (!b || typeof b !== "object") throw new Error(ui("本机备份格式不正确"));
      if (Array.isArray(b)) return { ops: b };
      if ("ops" in b && Array.isArray(b.ops)) return { ...b, uncertain: true };
      if ("undo" in b && (b.direction === "undo" || b.direction === "redo" || b.direction === "guarded")) {
        return { ops: b.direction === "undo" ? b.undo : b.redo, direction: b.direction, entry: b, uncertain: true };
      }
      throw new Error(ui("本机备份格式不正确"));
    });
    for (const { ops, entry, direction } of parsed) {
      if (!Array.isArray(ops) || ops.some((op) => typeof op?.type !== "string") ||
          (direction && !["undo", "redo", "guarded"].includes(direction)) ||
          (entry && (!Array.isArray(entry.undo) || !Array.isArray(entry.redo) || !Array.isArray(entry.constraints)))) {
        throw new Error(ui("本机备份格式不正确"));
      }
    }
    for (const batch of parsed) {
      if (batch.entry) {
        batch.direction ??= "guarded";
        this.pending.push(batch);
      } else if (batch.uncertain && batch.ops.every((op) => op.type === "grow" || (op.type === "pivot" && op.pivot === undefined))) {
        this.pending.push(batch);
      } else {
        this.recoveryMessage = ui("部分本机编辑缺少原内容，无法核对协作变更。请在「本地记录」中查看。");
        this.keepLocal(batch.ops, this.recoveryMessage);
      }
    }
    this.rebuild();
    if (!this.pending.length) this.persistPending();
  }

  private async flush(): Promise<void> {
    this.persistPending();
    if (this.inflight) return;
    if (this.confirmedVersion) return this.refresh();
    if (this.pending.length === 0) return;
    // 多次操作可以一起保存，但不能合并到超过服务端的请求上限，也不能拆开一次操作。
    let count = 0;
    let remaining = MAX_OPS_BYTES;
    for (const batch of this.pending) {
      const bytes = batch.bytes ??= editBytes(batch.ops);
      if (bytes > remaining) break;
      remaining -= bytes;
      count++;
    }
    const batches = this.inflight = this.pending.splice(0, count);
    const ops = batches.flatMap((b) => b.ops);
    // 后续编辑总在新草稿上进行。整批发出时保留提交点，确认时无需再遍历整张表。
    const optimistic = this.pending.length ? null : this.doc;
    this.saveState = "saving";
    this.emit();
    const pivotCount = ops.filter(writesPivot).length;
    let res: Receipt | undefined;
    try {
      const receipt = await request<Receipt>(`api/workbooks/${this.id}/ops`, {
        method: "POST",
        json: { ops, expectedVersion: this.base.version, clientId, ...(pivotCount && { includePivotResults: true }) },
      });
      // 网关返回空白页或响应中断时，不能清除待写入记录，尤其不能把版本号置为 undefined。
      if (!Number.isSafeInteger(receipt?.version) || receipt.version <= this.base.version) throw new Error(ui("未能确认保存版本"));
      res = receipt;
    } catch (e) {
      if (e instanceof HttpError && e.status === 409 && e.body?.latest?.id === this.id && Number.isSafeInteger(e.body.latest.version) &&
          e.body.latest.version > this.base.version && Array.isArray(e.body.latest.sheets)) {
        // 别人刚改过：在最新版本上重放自己的操作，再提交一次
        this.base = normalizeWorkbook(e.body.latest);
        this.pending.unshift(...batches);
        this.inflight = null;
        this.rebuild();
        this.persistPending();
        this.lastRemote = { by: this.base.updatedBy?.label, at: Date.now() };
      } else if (e instanceof HttpError && e.status >= 400 && e.status < 500) {
        // 服务端拒绝整批时保留输入以便核对，不能直接重放已被权限拦截的命令。
        this.keepLocal(ops, e.message);
        this.dropHistory(batches);
        this.inflight = null;
        this.saveState = "error";
        this.rebuild();
        this.persistPending();
        this.emit();
        this.onError?.(e.message);
      } else {
        // 网络断了：保留，稍后重试
        for (const batch of batches) {
          batch.uncertain = true;
          if (batch.entry) batch.direction ??= "guarded";
        }
        this.pending.unshift(...batches);
        this.inflight = null;
        this.saveState = "offline";
        this.emit();
        this.scheduleRetry();
        return;
      }
    }
    if (res) {
      // 版本号确认后，这批操作绝不能再入队。旧服务端缺少透视结果或本地无法还原时，
      // 先读回已保存版本，再校验排队期间的新编辑。断网时也只重试读取。
      this.inflight = null;
      this.markPivotRefresh(res.version, ops);
      try {
        this.confirmEdits(res, batches, ops, optimistic, pivotCount);
      } catch {
        this.confirmedVersion = res.version;
        for (const batch of this.pending) if (batch.entry) batch.direction ??= "guarded";
        this.persistPending();
        return this.refresh();
      }
      this.saveState = this.pending.length ? "saving" : "saved";
      this.persistPending();
    }
    this.emit();
    if (this.pending.length) return this.flush();
    if (this.refreshQueued) {
      this.refreshQueued = false;
      await this.refresh();
    }
  }

  private scheduleRetry() {
    if (this.disposed) return;
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => void this.flush(), 3000);
  }

  private confirmEdits(res: Receipt, batches: Batch[], ops: Op[], optimistic: Workbook | null, pivotCount: number) {
    const { version, updatedAt, updatedBy, pivotResults } = res;
    const meta = { version, updatedAt, updatedBy };
    if (!pivotCount) {
      const next = optimistic ?? draftForOps(this.base, ops);
      if (!optimistic) this.applyLocal(next, ops);
      this.base = { ...next, ...meta };
      Object.assign(this.doc, meta);
      return;
    }
    // 取数版本或易变公式可能在请求期间变化。只使用写锁内生成的结果，并整批确认。
    if (!Array.isArray(pivotResults) || pivotResults.length !== pivotCount || pivotResults.some((out) =>
      !out?.cells || !out.styles || !Number.isSafeInteger(out.rows) || !Number.isSafeInteger(out.cols))) {
      throw new Error(ui("透视结果需要重新读取"));
    }
    const changes = new Map<UndoEntry, HistoryChange>();
    let before = this.base, index = 0;
    for (const batch of batches) {
      const count = batch.ops.filter(writesPivot).length;
      const next = draftForOps(before, batch.ops);
      this.applyLocal(next, batch.ops, pivotResults.slice(index, index + count));
      index += count;
      if (count && batch.entry) changes.set(batch.entry, captureHistory(before, next, batch.ops, true));
      before = next;
    }
    this.base = { ...before, ...meta };
    for (const [entry, change] of changes) Object.assign(entry, change);
    this.rebuild();
  }

  onError?: (message: string) => void;

  private dropHistory(batches: Batch[]) {
    const dropped = new Set(batches.flatMap((b) => [b.entry, b.replacement]));
    this.undoStack = this.undoStack.filter((e) => !dropped.has(e));
    this.redoStack = this.redoStack.filter((e) => !dropped.has(e));
  }

  /** doc = base + 还没确认的操作 */
  private rebuild() {
    let doc = this.base;
    const keep: Batch[] = [];
    for (const batch of this.pending) {
      try {
        const { entry, direction } = batch;
        if (direction && entry) {
          // 断线时服务端可能已提交，只有响应丢失。命中操作后的状态就不再重复插行、移动或排序。
          if (batch.uncertain && matchesHistory(doc, direction === "undo" ? entry.undo : entry.redo, entry.constraints)) continue;
          if (!matchesHistory(doc, direction === "undo" ? entry.redo : entry.undo, entry.constraints)) {
            throw new Error(direction === "guarded" ? ui("数据或权限已变化，已取消这次操作，请检查最新内容后重试") : staleHistory);
          }
          if (direction !== "guarded") batch.ops = entry[direction];
        }
        // 一次操作可以同时改多张表，重放失败时也不能留下半批更改。
        batch.bytes = editBytes(batch.ops);
        const trial = draftForOps(doc, batch.ops);
        this.applyLocal(trial, batch.ops);
        if (entry && !direction) {
          Object.assign(entry, captureHistory(doc, trial, batch.ops));
          if (!entry.undo.length) this.dropHistory([batch]);
        }
        doc = trial;
        if (batch.ops.length) keep.push(batch);
      } catch (e) {
        this.dropHistory([batch]);
        const message = e instanceof Error ? sheetError(e.message) : ui("无法重放这次编辑");
        this.keepLocal(batch.ops, message, batch.entry?.label);
        if (this.onError) this.onError(message);
        else this.recoveryMessage = message;
      }
    }
    this.pending = keep;
    if (!keep.length && this.saveState === "saving") this.saveState = "saved";
    this.doc = doc;
    this.computeDirty = true;
    this.recompute();
  }

  clearUndoAfterRestore() {
    if (this.saveState !== "saved") return;
    this.undoStack = [];
    this.redoStack = [];
    this.emit();
  }

  private replayChange(evt: Receipt & { id: string; source: string; ops: Op[] }) {
    if (evt.id !== this.id || (evt.source !== "ui" && evt.source !== "agent") ||
        evt.version !== this.base.version + 1 || this.confirmedVersion || this.pending.length ||
        this.saveState !== "saved" || !Array.isArray(evt.ops) || !evt.ops.length ||
        !evt.ops.every((op) => replayable.has(op?.type) || (op?.type === "clear" && (op.what ?? "content") === "content"))) return false;
    let next: Workbook;
    try {
      next = draftForOps(this.base, evt.ops);
      // 这里只重放服务端已经提交并广播的操作。写权限属于实际发起人，本机新编辑仍在两端校验。
      for (const op of evt.ops) applyOp(next, op);
    } catch {
      return false;
    }
    const { version, updatedAt, updatedBy } = evt;
    this.base = this.doc = { ...next, version, updatedAt, updatedBy };
    this.recompute();
    this.emit();
    this.onRemoteChange?.();
    return true;
  }

  private remoteChange(evt: any) {
    if (evt.clientId === clientId) return;
    if (evt.version <= this.base.version) return;
    if (evt.source === "restore") this.clearUndoAfterRestore();
    this.markPivotRefresh(evt.version, evt.ops);
    if (evt.source !== "meta" && evt.updatedBy?.label) this.lastRemote = { by: evt.updatedBy.label, at: Date.now() };
    if (this.inflight) {
      this.refreshQueued = true;
      return;
    }
    if (!this.replayChange(evt)) void this.refresh();
  }

  async refresh() {
    if (this.disposed) return;
    if (this.inflight || this.readingConfirmed) {
      this.refreshQueued = true;
      return;
    }
    const required = this.confirmedVersion;
    if (required) this.readingConfirmed = true;
    try {
      const latest = await request<Workbook>(`api/workbooks/${this.id}`, {
        cache: "no-store",
        signal: AbortSignal.timeout(10000),
        // 已收到写回执但本地无法重放时，即使版本相同也必须重新取得完整内容。
        ...(!required && { headers: { "If-None-Match": workbookTag(this.id, this.base.version) } }),
      });
      if (this.disposed) return;
      if (this.inflight || required !== this.confirmedVersion) {
        this.refreshQueued = true;
        return;
      }
      if (latest?.id !== this.id || !Number.isSafeInteger(latest.version) || latest.version < required || !Array.isArray(latest.sheets)) {
        throw new Error(ui("暂时无法读取最新版本"));
      }
      if (!required && latest.version <= this.base.version) return;
      this.base = latest;
      const hadPending = this.pending.length > 0;
      this.rebuild();
      if (required || hadPending) {
        this.confirmedVersion = 0;
        this.saveState = this.pending.length ? "saving" : "saved";
        this.persistPending();
      }
      this.emit();
      this.onRemoteChange?.();
    } catch {
      if (required && !this.disposed) {
        this.saveState = "offline";
        this.emit();
        this.scheduleRetry();
      }
      return;
    } finally {
      if (required) this.readingConfirmed = false;
    }
    if (this.pending.length) void this.flush();
    else if (this.refreshQueued) {
      this.refreshQueued = false;
      void this.refresh();
    }
  }

  // ------------------------------------------------------------ 在线协作者

  private presenceTimer: any = null;
  private lastPresence = "";
  sendPresence(data: { sheet: string; sel: any; editing?: boolean; name?: string }) {
    const key = JSON.stringify(data);
    if (key === this.lastPresence) return;
    this.lastPresence = key;
    clearTimeout(this.presenceTimer);
    this.presenceTimer = setTimeout(() => {
      if (this.disposed || isLeaving()) {
        this.lastPresence = "";
        return;
      }
      request(`api/workbooks/${this.id}/presence`, { method: "POST", json: { clientId, ...data } })
        .then((r: any) => {
          this.presence = (r.users ?? []).filter((u: Presence) => u.clientId !== clientId);
          this.emit();
        })
        .catch(() => {});
    }, 150);
  }

  heartbeat() {
    this.lastPresence = "";
  }
}

/** 版本正文只读。名称、删除状态和复制下载权限继续跟随源表。 */
export class VersionController extends WorkbookController {
  unavailable = false;

  constructor(id: string, vid: string) {
    super(id, vid);
  }
  async load() {
    type Access = Pick<Workbook, "createdBy" | "settings"> & { permissionVersion: number };
    type Snapshot = SavedVersion & Access & Pick<Workbook, "title" | "sheets">;
    const path = `api/workbooks/${this.id}/versions/${encodeURIComponent(this.versionId)}`;
    const [v] = await Promise.all([
      request<Snapshot>(path, { cache: "no-store", signal: AbortSignal.timeout(30000) }), loadMe(true),
    ]);
    if (this.disposed) return this;
    if (!isVersion(v) || v.id !== this.versionId || v.deletedAt || !Array.isArray(v.sheets) || v.sheets.length !== v.sheetCount) {
      throw new Error(ui("版本内容不完整，请刷新重试"));
    }
    this.versionName = v.name;
    this.base = normalizeWorkbook({
      id: this.id, title: v.title, sheets: v.sheets, version: v.docVersion, createdBy: v.createdBy,
      settings: v.settings, updatedAt: v.at, updatedBy: { kind: "user", id: v.by, label: v.by },
    });
    this.doc = this.base;
    this.recompute();
    let permission = v.permissionVersion, revision = v.revision, check = 0;
    const update = (meta: Pick<Workbook, "createdBy" | "settings" | "version"> & { deletedAt?: string | null }) => {
      if (this.disposed || meta.version <= permission) return;
      permission = meta.version;
      this.doc = { ...this.doc, settings: meta.settings, createdBy: meta.createdBy };
      if (meta.deletedAt) { check++; this.unavailable = true; }
      else if (this.unavailable) void reload();
      this.emit();
    };
    const notice = (event: SavedVersion) => {
      if (this.disposed) return;
      if (event?.id === v.id && isVersion(event) && event.revision >= revision) {
        revision = event.revision;
        this.versionName = event.name;
        this.unavailable = !!event.deletedAt;
        check++;
      }
      this.versionsEpoch++;
      this.emit();
    };
    const reload = async () => {
      const seq = ++check;
      try {
        const meta = await request<SavedVersion & Access>(path + "/meta", { cache: "no-store", signal: AbortSignal.timeout(12000) });
        if (this.disposed || seq !== check || !isVersion(meta) || meta.id !== v.id) return;
        notice(meta);
        update({ ...meta, version: meta.permissionVersion });
      } catch (error) {
        if (this.disposed || seq !== check || !(error instanceof HttpError) || error.status !== 404) return;
        this.unavailable = true;
        this.emit();
      }
    };
    this.unsub = subscribe(this.id, { change: update, versions: notice }, (connected) => {
      this.connected = connected;
      if (connected) void reload();
      this.emit();
    });
    return this;
  }
  async refresh() {}
  sendPresence() {}
}
