import { ui } from "./i18n";
import { useCallback, useEffect, useState } from "react";
import { request } from "./api";
import { I } from "./icons";
import { promptDialog, toast } from "./ui";

type Address = { url: string | null; state: "none" | "pending" | "error" | "ready" | "unknown"; setupUrl: string | null };
type Share = { canShare: boolean; token: string | null; address: Address };

const usable = (a: Address) => !!a.url && a.state === "ready";

/** 全网可看：外部的人不用登录，通过这台电脑的域名打开，只能查看。 */
export function PublicShare({ id }: { id: string }) {
  const [share, setShare] = useState<Share | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  // 选了可阅读但还没有域名。只记在这个窗口里，域名可用后再真正公开，不会留到以后悄悄生效。
  const [wanted, setWanted] = useState(false);
  const path = `api/workbooks/${id}/share`;

  const load = useCallback(() => request<Share>(path, { cache: "no-store", signal: AbortSignal.timeout(10000) })
    .then((next) => { setShare(next); setFailed(false); }, () => setFailed(true)), [path]);
  useEffect(() => void load(), [load]);

  const save = useCallback(async (open: boolean) => {
    setBusy(true);
    try {
      setShare(await request<Share>(path, { method: "PUT", json: { public: open } }));
      setWanted(false);
      if (!open) toast(ui("已停止全网可看，原链接已失效"));
    } catch (error) {
      setWanted(false);
      toast(error instanceof Error ? error.message : ui("设置失败，请重试"), "error");
    } finally {
      setBusy(false);
    }
  }, [path]);

  const waiting = !!share && (wanted || !!share.token) && !usable(share.address);
  useEffect(() => {
    if (!waiting && !failed) return;
    const timer = setInterval(() => { if (!document.hidden) void load(); }, 4000);
    return () => clearInterval(timer);
  }, [waiting, failed, load]);
  useEffect(() => {
    if (wanted && !busy && share && !share.token && usable(share.address)) void save(true);
  }, [wanted, busy, share, save]);

  if (!share) return failed ? <div className="share-permissions"><div className="muted">{ui("未能读取全网可看设置，正在重试")}</div></div> : null;
  const { address, token, canShare } = share;
  const link = token && address.url ? `${address.url}?share=${token}` : "";
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      toast(ui("已复制公开链接"));
    } catch {
      await promptDialog({ title: ui("复制公开链接"), label: ui("请手动复制以下链接"), value: link, okText: ui("完成") });
    }
  };
  return (
    <div className="share-permissions share-public">
      <div className="share-permissions-title"><I.link size={15} /> {ui("全网可看")}</div>
      <label>
        {ui("互联网上获得链接的人")}
        <select className="select" aria-label={ui("互联网上获得链接的人")} disabled={busy || !canShare} value={token || wanted ? "view" : "none"}
          onChange={(e) => {
            if (e.target.value === "none") {
              setWanted(false);
              if (token) void save(false);
            } else if (usable(address)) void save(true);
            else setWanted(true);
          }}>
          <option value="none">{ui("不可访问")}</option>
          <option value="view">{ui("可查看")}</option>
        </select>
      </label>
      {!canShare && <div className="muted">{ui("仅创建者可以设置全网可看")}</div>}
      {(wanted || token) && !usable(address) && (
        <div className="share-domain" role="status">
          <div>{address.state === "pending" ? ui("域名正在生效，请稍候") : address.state === "error" ? ui("这台电脑的域名暂时不可用") : ui("需要先为这台电脑设置域名")}</div>
          <div className="muted">
            {address.state === "pending" ? ui("域名生效后，这里会自动给出链接。") : address.state === "error" ? ui("请在官网的电脑页面检查域名设置。恢复后公开链接就能打开。")
              : address.setupUrl ? ui("别人通过这个域名打开链接，不用登录。设置好后，这里会自动给出链接。")
                : ui("请在官网「我的电脑」里设置域名，再回到这里。")}
          </div>
          {address.state !== "pending" && address.setupUrl && <a className="btn primary" href={address.setupUrl} target="_blank" rel="noreferrer">{address.state === "error" ? ui("检查域名") : ui("设置域名")}</a>}
        </div>
      )}
      {link && usable(address) && <>
        <div className="share-link">
          <input className="input" readOnly value={link} aria-label={ui("公开链接")} onFocus={(e) => e.target.select()} />
          <button className="btn primary" onClick={() => void copy()}>{ui("复制")}</button>
        </div>
        <div className="muted">
          {ui("不用登录即可查看，不能编辑。 隐藏的工作表和公式也会一起公开，评论不会。")}
        </div>
      </>}
    </div>
  );
}
