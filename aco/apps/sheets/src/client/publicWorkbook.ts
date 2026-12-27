import { ui } from "./i18n";
import { normalizeWorkbook } from "../shared/model.js";
import { api } from "./api";
import { publicToken } from "./publicMode";
import type { Workbook } from "./types";
import { WorkbookController } from "./workbook";

const POLL_MS = 15000;
const RELOADED = "pac-sheets-public-reload";

/** 公开链接：只读，定时看有没有新内容，停止分享后立即收起内容。 */
export class PublicController extends WorkbookController {
  unavailable = false;
  private etag = "";
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    super("public");
  }
  override get readOnly() { return true; }
  override get isPublic() { return true; }

  async load() {
    if (!await this.read()) throw new Error(this.unavailable ? ui("链接无效或已停止分享") : ui("加载失败，请检查网络后刷新"));
    if (this.disposed) return this;
    this.recompute();
    document.addEventListener("visibilitychange", this.visible);
    this.unsub = () => {
      clearTimeout(this.timer);
      document.removeEventListener("visibilitychange", this.visible);
    };
    this.schedule();
    return this;
  }

  /** true 表示手上的内容是最新的。 */
  private async read() {
    try {
      const response = await fetch(api(`api/public/${publicToken}`), {
        cache: "no-store", headers: this.etag ? { "if-none-match": this.etag } : {}, signal: AbortSignal.timeout(30000),
      });
      this.connected = true;
      if (response.status === 304) return true;
      if (response.status === 401) return this.reopen();
      if (response.status === 404 || response.status === 403) {
        this.unavailable = true;
        return false;
      }
      if (!response.ok) return false;
      const doc = await response.json() as Workbook;
      if (this.disposed) return false;
      this.etag = response.headers.get("etag") ?? "";
      this.unavailable = false;
      this.base = normalizeWorkbook({ ...doc, id: this.id }) as Workbook;
      this.doc = this.base;
      return true;
    } catch {
      this.connected = false;
      return false;
    }
  }

  // 访客身份由网关签发，电脑重启后会失效。重新打开同一个地址就会换一个新的，避免反复刷新。
  private reopen() {
    const last = Number(sessionStorage.getItem(RELOADED));
    if (Date.now() - last > 60000) {
      sessionStorage.setItem(RELOADED, String(Date.now()));
      location.reload();
    }
    return false;
  }

  private visible = () => { if (!document.hidden) void this.poll(); };

  private schedule() {
    clearTimeout(this.timer);
    if (!this.disposed) this.timer = setTimeout(() => void this.poll(), POLL_MS);
  }

  private async poll() {
    if (this.disposed) return;
    clearTimeout(this.timer);
    if (!document.hidden) {
      const before = this.doc;
      await this.read();
      if (this.disposed) return;
      if (this.doc !== before) this.recompute();
      this.emit();
    }
    this.schedule();
  }

  async refresh() {}
  sendPresence() {}
}
