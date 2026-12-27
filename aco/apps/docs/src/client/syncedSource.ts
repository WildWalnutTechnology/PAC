import { ui } from "./i18n.js";
import { api, subscribeDocs, type SyncedSource } from "./api.js";

type SyncState = {
  source: SyncedSource | null;
  newer: SyncedSource | null;
  dirty: boolean;
  saving: boolean;
  error: string;
};

const unavailable = ui("源内容已删除或无权访问");
const empty: SyncState = { source: null, newer: null, dirty: false, saving: false, error: "" };

// 每个引用只允许一笔写入在途。用户继续输入时只排队最新内容，上一笔成功后
// 用它的回执版本保存下一笔。远端轮询不能给未提交的草稿换掉原版本。
export class SyncedSourceSession {
  private state = empty;
  private listeners = new Set<() => void>();
  private timer?: ReturnType<typeof setTimeout>;
  private local: object | null = null;
  private seq = 0;
  private focused = false;
  constructor(readonly docId: string, readonly blockId: string) {}

  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private patch(change: Partial<SyncState>) {
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }

  connect = () => {
    if (!this.docId || !this.blockId) return;
    const refresh = () => {
      if (document.visibilityState === "visible") void this.load();
    };
    const off = subscribeDocs("tree", () => void this.load());
    const edited = subscribeDocs("agent-edit", (event) => {
      if (JSON.parse(event.data).docId === this.docId) refresh();
    });
    refresh();
    const interval = setInterval(refresh, 4000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      off();
      edited();
      clearInterval(interval);
      clearTimeout(this.timer);
      document.removeEventListener("visibilitychange", refresh);
      this.seq++;
      this.focused = false;
      if (!this.state.error) void this.flush();
    };
  };

  private hide() {
    clearTimeout(this.timer);
    this.local = null;
    this.patch({ ...empty, error: unavailable });
  }

  load = async () => {
    if (this.state.saving) return;
    const seq = ++this.seq;
    try {
      const current = await api.getBlock(this.docId, this.blockId);
      if (seq !== this.seq) return;
      if (current.node.type === "syncedBlock") return this.hide();
      const { source, dirty, error } = this.state;
      if (source && (dirty || this.focused)) {
        const changed = source.blockRevision !== current.blockRevision;
        const access = { editable: current.editable, canCopy: current.canCopy, canExport: current.canExport, title: current.title };
        this.patch({
          source: { ...source, ...access },
          newer: changed ? current : null,
          error: dirty && !changed ? error : "",
        });
      } else {
        this.patch({ source: current, newer: null, error: "" });
      }
    } catch (e) {
      if (seq !== this.seq) return;
      if (denied(e)) this.hide();
      else this.patch({ error: ui("无法获取源内容，请检查连接") });
    }
  };

  focus = () => { this.focused = true; };
  blur = () => {
    this.focused = false;
    if (this.state.newer && !this.local) this.useLatest();
    else if (!this.state.error) void this.flush();
  };
  edit = (node: object) => {
    if (!this.state.source?.editable) return;
    this.local = node;
    if (!this.state.dirty) this.patch({ dirty: true });
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { if (!this.state.error) void this.flush(); }, 600);
  };

  useLatest = () => {
    if (!this.state.newer || this.state.saving) return;
    this.local = null;
    this.patch({ ...empty, source: this.state.newer });
  };
  replaceLatest = (revision: string) => {
    if (!this.state.newer || this.state.newer.blockRevision !== revision) return;
    this.patch({ source: this.state.newer, newer: null });
    void this.flush();
  };
  flush = async () => {
    const { source, newer, saving } = this.state;
    const draft = this.local;
    if (!draft || !source?.editable || newer || saving) return;
    clearTimeout(this.timer);
    this.seq++;
    this.patch({ saving: true, error: "" });
    try {
      const saved = await api.putBlock(this.docId, this.blockId, draft, source.blockRevision);
      if (this.local === draft) this.local = null;
      this.patch({ source: saved, saving: false, dirty: !!this.local });
      if (this.local) void this.flush();
    } catch (e) {
      this.patch({ saving: false, error: ui("同步未完成，已保留本次编辑") });
      if (denied(e) || status(e) === 409) await this.load();
    }
  };
}

const status = (e: unknown) => e instanceof Error && "status" in e ? e.status : undefined;
const denied = (e: unknown) => status(e) === 403 || status(e) === 404;
