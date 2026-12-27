import { ui } from "./i18n";
import { useState } from "react";
import { HttpError, request } from "./api";
import { validPersonal, type PersonalTemplate } from "./templateLibrary";

export function TemplateSettings({ item, remove, cancel, refresh }: {
  item: PersonalTemplate;
  remove: boolean;
  cancel: () => void;
  refresh: (id: string) => void;
}) {
  const [name, setName] = useState(item.title);
  const [description, setDescription] = useState(item.description);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const submit = async () => {
    if (pending || stale || !name.trim()) return;
    setPending(true);
    setError("");
    try {
      const saved = await request(`api/templates/mine/${item.id}`, {
        method: remove ? "DELETE" : "PATCH",
        json: remove ? { version: item.version } : { version: item.version, title: name.trim(), description },
      });
      if (remove ? saved.ok !== true : !validPersonal(saved) || saved.id !== item.id || saved.version !== item.version + 1) {
        throw new Error(ui("未能确认保存结果，请刷新模板列表"));
      }
      refresh(remove ? "" : item.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : ui("保存失败"));
      setStale(!(e instanceof HttpError) || e.status === 404 || e.status === 409);
      setPending(false);
    }
  };
  return (
    <form className="copy-form template-settings" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <strong>{remove ? ui("删除模板") : ui("编辑模板信息")}</strong>
      {remove ? (
        <p>{ui("确定删除「{0}」吗？删除后无法恢复。用它创建的表格会保留。", item.title)}</p>
      ) : (
        <>
          <label className="field-label" htmlFor="new-template-name">{ui("模板名称")}</label>
          <input id="new-template-name" className="input" value={name} onChange={(e) => setName(e.target.value)} disabled={pending} maxLength={200} autoFocus />
          <label className="field-label" htmlFor="new-template-info">{ui("模板说明")}</label>
          <input id="new-template-info" className="input" value={description} onChange={(e) => setDescription(e.target.value)} disabled={pending} maxLength={200} />
          <p>{ui("要替换表格内容，请在表格右上角选择「更多 → 保存为我的模板」，再选择要更新的模板。")}</p>
        </>
      )}
      {error && <div role="alert" className="field-error">{error}</div>}
      <div className="template-buttons">
        <button type="button" className="btn" onClick={cancel} disabled={pending} autoFocus={remove}>{ui("取消")}</button>
        {stale ? <button type="button" className="btn primary" onClick={() => refresh(item.id)}>{ui("刷新列表")}</button> : (
          <button type="submit" className={`btn ${remove ? "danger" : "primary"}`} disabled={pending || !name.trim()}>
            {pending ? ui("正在处理…") : remove ? ui("确认删除") : ui("保存")}
          </button>
        )}
      </div>
    </form>
  );
}
