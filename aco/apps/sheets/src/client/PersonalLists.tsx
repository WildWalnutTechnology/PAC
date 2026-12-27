import { ui } from "./i18n";
import { observeListEdges } from "./listEdges";
import { useEffect, useState } from "react";
import { listSignature, matchList } from "../shared/listCatalog.js";
import { HttpError, request } from "./api";
import type { ListRule } from "./ListPicker";
import { Dialog, toast } from "./ui";

const path = "api/lists/mine";
const timeout = () => AbortSignal.timeout(15000);
const failure = (error: unknown, fallback: string) => error instanceof Error
  ? error.name === "TimeoutError" ? ui("请求超时，请重新打开列表核对") : error.message
  : fallback;
type Item = { title: string; id: string; version: number; rule: ListRule };
type Action =
  | { kind: "save"; workbook: string; version: number; sheet: string; ruleId: string; rule: ListRule }
  | { kind: "rename" | "delete"; item: Item };

export function ListPreview({ rule }: { rule: ListRule }) {
  return <span className="list-preview">
    {rule.options.slice(0, 5).map((o, i) => <span key={i}>
      {!rule.noColor && o.color && <i style={{ backgroundColor: o.color }} />}{o.value}
    </span>)}
  </span>;
}

function useLists() {
  const [items, set] = useState<Item[]>();
  const [error, fail] = useState("");
  const [epoch, change] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    request<{ lists: Item[] }>(path, { signal: AbortSignal.any([controller.signal, timeout()]) }).then((data) => {
      if (!controller.signal.aborted) set(data.lists);
    }, (err) => {
      if (!controller.signal.aborted) fail(failure(err, ui("暂时无法读取我的列表")));
    });
    return () => controller.abort();
  }, [epoch]);
  const reload = () => { set(undefined); fail(""); change((v) => v + 1); };
  return { items, reload, status: error ? <div role="alert">{error} <button className="link-btn" onClick={reload}>{ui("重试")}</button></div> :
    !items ? <div className="muted" role="status">{ui("正在读取我的列表…")}</div> : null };
}

// 编辑单项时核对版本，已应用到其他工作簿的副本不再引用此目录。
function ListEdit({ action, cancel, done }: { action: Action; cancel: () => void; done: () => void }) {
  const removing = action.kind === "delete", saving = action.kind === "save";
  const [name, setName] = useState(saving ? "" : action.item.title);
  const [replace, setReplace] = useState<Item>();
  const [pending, wait] = useState(false);
  const [error, fail] = useState("");
  const title = name.trim();
  const rule = saving ? action.rule : action.item.rule;
  const submit = async () => {
    if (pending || (!removing && !title)) return;
    wait(true);
    fail("");
    try {
      if (saving) {
        await request("api/workbooks/" + action.workbook + "/lists", { signal: timeout(), method: "POST", json: {
          title, sheet: action.sheet, ruleId: action.ruleId, expectedVersion: action.version,
          signature: listSignature(rule), listId: replace?.id, version: replace?.version,
        } });
        toast(replace ? ui("已更新我的列表") : ui("已存为我的列表"), "ok");
      } else {
        await request(path + "/" + action.item.id, {
          signal: timeout(), method: removing ? "DELETE" : "PATCH", json: { title, version: action.item.version },
        });
        toast(removing ? ui("已删除个人列表") : ui("已重命名个人列表"), "ok");
      }
      done();
    } catch (err) {
      if (saving && err instanceof HttpError && err.body?.error === "list_exists") {
        const other = await request<{ lists: Item[] }>(path, { signal: timeout() }).catch(() => null);
        const match = other?.lists.find((v) => v.title.toLowerCase() === title.toLowerCase());
        if (match) { setReplace(match); return; }
      }
      if (err instanceof HttpError && ["list_changed", "not_found"].includes(err.body?.error)) {
        toast(err.message, "info");
        done();
        return;
      }
      fail(failure(err, ui("操作失败，请重试")));
    } finally {
      wait(false);
    }
  };
  return <Dialog title={removing ? ui("删除个人列表") : saving ? ui("存为我的列表") : ui("重命名个人列表")}
    okText={removing ? ui("删除") : replace ? ui("确认更新") : ui("保存")} danger={removing}
    onOk={submit} onClose={cancel} closeDisabled={pending} okDisabled={pending || !title}>
    <div className="list-picker list-edit">
      {removing ? <strong>{ui("确定删除「{0}」吗？", title)}</strong> :
        <input className="input" autoFocus aria-label={ui("个人列表名称")} value={name} maxLength={80} disabled={pending}
          placeholder={ui("列表名称，例如 项目状态")} onChange={(e) => { setName(e.target.value); setReplace(undefined); fail(""); }} />}
      <div className="muted">{rule.multiple ? ui("多选") : ui("单选")} · {ui("选项数：{0}", rule.options.length)}</div>
      <ListPreview rule={rule} />
      {replace && <div role="alert">{ui("个人列表中已有「{0}」（{1} 项）。可改名另存，或用以上选项更新。", replace.title, replace.rule.options.length)}</div>}
      <div className="muted">{saving && !replace
        ? ui("仅本人可见。保存当前选项、颜色和验证设置，不保留来源。")
        : ui("已经应用到工作表的选项不会改变。")}</div>
      {error && <div role="alert">{error}</div>}
    </div>
  </Dialog>;
}

export function SaveList({ action, close }: { action: Extract<Action, { kind: "save" }>; close: () => void }) {
  return <ListEdit action={action} cancel={close} done={close} />;
}

const PAGE = 24;

export function PersonalLists({ close, apply, tabs }: {
  close: () => void; apply: (rule: ListRule) => void; tabs: React.ReactNode;
}) {
  const { items, reload, status } = useLists();
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [selected, select] = useState<Item>();
  const [edit, setEdit] = useState<Action>();
  const [pending, wait] = useState(false);
  const results = items?.filter((item) => matchList({ sheet: item.title, rule: item.rule }, query)) ?? [];
  const visible = results.slice(page * PAGE, (page + 1) * PAGE);
  const chosen = selected && visible.includes(selected) ? selected : visible[0];
  const reset = () => { setEdit(undefined); select(undefined); setPage(0); reload(); };
  const confirm = async () => {
    if (!chosen || pending) return;
    wait(true);
    try {
      const item = await request<Item>(path + "/" + chosen.id + "?version=" + chosen.version, { signal: timeout() });
      apply(item.rule);
      close();
    } catch (error) {
      if (error instanceof HttpError && (error.status === 404 || error.status === 409)) reset();
      toast(failure(error, ui("暂时无法使用列表")), "info");
    } finally {
      wait(false);
    }
  };
  if (edit) return <ListEdit action={edit} cancel={() => setEdit(undefined)} done={reset} />;
  return <Dialog title={ui("复用已有列表")} width={520} onClose={close} closeDisabled={pending} onOk={confirm}
    okText={ui("使用列表")} okDisabled={!chosen || pending}>
    <fieldset className="list-picker" disabled={pending}>
      {tabs}
      <input type="search" className="input" aria-label={ui("搜索我的列表")} placeholder={ui("搜索名称、选项或输入提示")} maxLength={500}
        autoFocus value={query} onChange={(e) => { setQuery(e.target.value); select(undefined); setPage(0); }} />
      {status}
      {items && !visible.length && <div className="muted">{query ? ui("未找到匹配的个人列表") :
        ui("暂无个人列表。在已有下拉列表的工作簿里，选中列表并点「存为我的列表」。")}</div>}
      <div className="list-choices list-edges" ref={observeListEdges} role="radiogroup" aria-label={ui("个人下拉列表")} key={query + "/" + page}>
        {visible.map((item) => <label key={item.id} className="list-choice">
          <input type="radio" name="personal-list" checked={chosen === item} onChange={() => select(item)} />
          <span>
            <span className="list-address"><b title={item.title}>{item.title}</b>
              <small>{item.rule.multiple ? ui("多选") : ui("单选")} · {ui("选项数：{0}", item.rule.options.length)}</small>
            </span>
            <ListPreview rule={item.rule} />
          </span>
        </label>)}
      </div>
      {results.length > PAGE && <div className="list-paging">
        <button className="link-btn" disabled={!page} onClick={() => setPage(page - 1)}>{ui("上一页")}</button>
        {page + 1} / {Math.ceil(results.length / PAGE)}
        <button className="link-btn" disabled={(page + 1) * PAGE >= results.length} onClick={() => setPage(page + 1)}>{ui("下一页")}</button>
      </div>}
      {chosen && <>
        <div className="list-actions">
          <button className="link-btn" onClick={() => setEdit({ kind: "rename", item: chosen })}>{ui("重命名")}</button>
          <button className="link-btn" onClick={() => setEdit({ kind: "delete", item: chosen })}>{ui("删除列表")}</button>
        </div>
        <div className="muted">{ui("应用后，协作者可以看到选项。以后修改个人列表不会影响工作表。")}</div>
      </>}
    </fieldset>
  </Dialog>;
}
