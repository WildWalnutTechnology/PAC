import { ui } from "./i18n";
import { useEffect, useRef, useState } from "react";
import { HttpError, request } from "./api";
import { workbookCreator } from "./creation";
import { useNavigation } from "./navigation";
import { useTemplateList, validPersonal, type PersonalTemplate } from "./templateLibrary";
import type { Summary } from "./types";
import { Dialog, showDialog, toast } from "./ui";

type Source = Pick<Summary, "id" | "title" | "version">;
type Props = { source: Source; template: boolean; versionId?: string; versionName?: string; onClose: () => void };

export function duplicateWorkbook({ id, title, version }: Source, versionId?: string, versionName?: string) {
  const source = { id, title, version };
  showDialog((onClose) => <CopyDialog template={false} source={source} versionId={versionId} versionName={versionName} onClose={onClose} />);
}

export function saveAsTemplate({ id, title, version }: Source, versionId?: string, versionName?: string) {
  const source = { id, title, version };
  showDialog((onClose) => <CopyDialog template source={source} versionId={versionId} versionName={versionName} onClose={onClose} />);
}

function CopyDialog({ template, source, versionId, versionName, onClose }: Props) {
  const { open } = useNavigation();
  const [name, setName] = useState(template ? source.title.slice(0, 200) : ui("{0} 副本", source.title.slice(0, 197)));
  const [description, setDescription] = useState("");
  const library = useTemplateList(template);
  const [target, setTarget] = useState<PersonalTemplate | undefined>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const [create] = useState(workbookCreator);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const submit = async () => {
    if (pending || stale || !name.trim()) return;
    setPending(true);
    setError("");
    const query = versionId ? "?version=" + encodeURIComponent(versionId) : "";
    try {
      const payload = { title: name.trim(), expectedVersion: versionId ? undefined : source.version };
      if (template) {
        const saved = await request<PersonalTemplate>(`api/workbooks/${source.id}/template${query}`, {
          method: "POST", json: { ...payload, description, templateId: target?.id, templateVersion: target?.version },
        });
        if (!validPersonal(saved) || (target && (saved.id !== target.id || saved.version !== target.version + 1))) {
          throw new Error(ui("未能确认保存结果，请在「我的模板」中核对"));
        }
        onClose();
        toast(target ? ui("已更新个人模板") : ui("已保存到「模板中心 → 我的模板」"));
        return;
      }
      const copy = await create(`api/workbooks/${source.id}/duplicate${query}`, { json: payload });
      onClose();
      toast(ui("已创建副本"), "ok", { label: ui("打开"), run: () => open(copy.id) });
    } catch (err) {
      setStale(!!target && err instanceof HttpError && (err.status === 404 || err.body?.error === "template_changed"));
      setError(err instanceof Error ? err.message : ui("保存失败"));
      setPending(false);
    }
  };
  return (
    <Dialog title={template ? ui("保存为我的模板") : ui("创建副本")} onClose={onClose} closeDisabled={pending} onOk={submit} okDisabled={pending || stale || !name.trim()}
      okText={pending ? ui("正在保存…") : !template ? ui("创建") : target ? ui("确认更新") : ui("保存")}>
      <div className="copy-form">
        {versionName && <p>{ui("当前版本「{0}」", versionName)}</p>}
        {template && library.error && <p>{library.error} <button className="link-btn" onClick={library.reload}>{ui("重试")}</button></p>}
        {template && !!library.items?.length && (
          <>
            <label className="field-label" htmlFor="template-target">{ui("保存方式")}</label>
            <select id="template-target" className="input" disabled={pending} value={target?.id ?? ""} onChange={(e) => {
              const t = library.items?.find((item) => item.id === e.target.value);
              setTarget(t);
              setStale(false);
              setName(t?.title ?? source.title.slice(0, 200));
              setDescription(t?.description ?? "");
              setError("");
            }}>
              <option value="">{ui("新建模板")}</option>
              {library.items.map((t) => <option key={t.id} value={t.id}>{ui("更新「{0}」", t.title)}</option>)}
            </select>
          </>
        )}
        <label className="field-label" htmlFor="copy-title">{template ? ui("模板名称") : ui("副本名称")}</label>
        <input id="copy-title" ref={input} className="input" value={name} disabled={pending}
          onChange={(e) => setName(e.target.value)} maxLength={200} />
        {template && (
          <>
            <label className="field-label" htmlFor="template-description">{ui("模板说明")}</label>
            <input className="input" id="template-description" disabled={pending} value={description} placeholder={ui("选填，简述适用场景")}
              onChange={(e) => setDescription(e.target.value)} maxLength={200} />
          </>
        )}
        <p>{template ? ui("个人模板独立保存，仅你可见。") : ui("副本将保存在「最近访问」。")} {ui("包含表格内容和附件。评论、日期提醒、权限和历史记录不会复制。")}</p>
        {target && <p className="template-warning">{ui("确认后会替换「{0}」的全部内容。已用该模板新建的表格不受影响。", target.title)}</p>}
        {error && <div className="field-error" role="alert">{error}</div>}
        {stale && <button className="link-btn" onClick={() => {
          setTarget(undefined);
          setError(ui("已切换到新建模板。如需更新，请重新选择模板。"));
          setStale(false);
          library.reload();
        }}>{ui("刷新列表")}</button>}
      </div>
    </Dialog>
  );
}
