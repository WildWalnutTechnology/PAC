import { ui } from "./i18n";
import { useState } from "react";
import { imageSource } from "../shared/imageSource.js";
import { SheetPicture } from "./SheetPicture";
import type { ImagePlan } from "./imagePlacement";
import { I } from "./icons";
import { Dialog } from "./ui";

const PAGE = 40;

type Props = {
  plans: ImagePlan[];
  mode: "insert" | "cells" | "floating";
  close: () => void;
  submit: (items: ImagePlan[]) => void;
  floatInstead?: () => void;
};

export function PictureDialog({ plans, mode, close, submit, floatInstead }: Props) {
  const [replacements, setReplacements] = useState(new Set<ImagePlan>());
  const [issuesOnly, setIssuesOnly] = useState(false);
  const [page, setPage] = useState(0);
  const occupied = plans.filter((p) => !p.blocked && p.occupied);
  const replace = !!replacements.size;
  const ready = plans.filter((p) => !p.blocked && (replacements.has(p) || !p.occupied));
  const issues = plans.filter((p) => p.occupied || p.blocked);
  const visible = issuesOnly ? issues : plans;
  const pages = Math.ceil(visible.length / PAGE);
  const keep = plans.length - ready.length;
  const single = mode === "insert";
  const title = single ? ui("插入单元格图片") : mode === "cells" ? ui("转为单元格图片") : ui("转为浮动图片");
  const action = single && !replace ? floatInstead : () => submit(ready);
  const blocked = !single && !ready.length;
  const save = () => {
    if (blocked || !action) return;
    close();
    action();
  };
  const label = single ? replace ? ui("替换并插入") : ui("插入为浮动图片") : ready.length ? ui("转换 {0} 张图片", ready.length) : ui("没有可转换的图片");
  return (
    <Dialog title={title} width={464} onOk={save} okDisabled={blocked} okText={label} onClose={close} danger={replace}>
      <div className="picture-review">
        {single ? <p>{ui("{0} {1}。插入浮动图片可以保留原内容。", plans[0].ref, plans[0].blocked ?? plans[0].occupied)}</p> :
          <p>{keep ? ui("共 {0} 张图片，可转换 {1} 张，其余 {2} 张保持原样。", plans.length, ready.length, keep) : ui("可转换全部 {0} 张图片。", plans.length)}</p>}
        {!single && mode === "cells" && <div className="muted">{ui("图片左上角所在的单元格将作为落点，每格只能放一张图片。")}</div>}
        {!single && plans.length > 8 && (issues.length || pages > 1) ? <div className="picture-pages">
          {issues.length > 0 && <label className="check-row">
            <input type="checkbox" checked={issuesOnly} onChange={(e) => { setIssuesOnly(e.target.checked); setPage(0); }} />
            {ui("仅查看冲突（{0}）", issues.length)}
          </label>}
          <span className="tb-flex" />
          {pages > 1 && <>
            <button className="icon-btn" aria-label={ui("上一页")} disabled={!page} onClick={() => setPage(page - 1)}><I.chevronLeft /></button>
            <span aria-live="polite">{page + 1} / {pages}</span>
            <button className="icon-btn" aria-label={ui("下一页")} disabled={page >= pages - 1} onClick={() => setPage(page + 1)}><I.chevronRight /></button>
          </>}
        </div> : null}
        <div className="picture-targets" key={Number(issuesOnly) + "-" + page}>
          {visible.slice(page * PAGE, (page + 1) * PAGE).map((plan, i) => {
            const replacing = replacements.has(plan);
            const skip = plan.blocked || (!replacing && plan.occupied);
            const src = imageSource(plan.picture.src);
            return (
              <div key={i}>
                {src ? <SheetPicture src={src} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <I.image />}
                <strong>{plan.ref}</strong>
                <span className={skip || plan.occupied ? "conflict" : ""}>
                  {skip || (plan.occupied ? ui("将替换原内容") : <><I.check size={14} /> {ui("可转换")}</>)}
                  {!plan.blocked && plan.occupied && occupied.length > 1 && <button
                    className="picture-replace" aria-label={replacing ? ui("保留 {0}", plan.ref) : ui("替换 {0}", plan.ref)}
                    onClick={() => {
                      const next = new Set(replacements);
                      if (replacing) next.delete(plan);
                      else next.add(plan);
                      setReplacements(next);
                    }}>{replacing ? ui("保留") : ui("替换")}</button>}
                </span>
              </div>
            );
          })}
        </div>
        {!!occupied.length && <label className="check-row">
          <input type="checkbox" checked={replacements.size === occupied.length}
            ref={(el) => { if (el) el.indeterminate = replace && replacements.size !== occupied.length; }}
            onChange={(e) => setReplacements(new Set(e.target.checked ? occupied : []))} />
          <span>{single ? ui("替换该单元格的原内容") : ui("替换 {0} 个已占用单元格的原内容", occupied.length)}</span>
        </label>}
        {replace && <div className="field-error">{ui("已选择替换 {0} 处，将清除原有的值、链接、提醒、图片和附件。可以撤销。", replacements.size)}</div>}
      </div>
    </Dialog>
  );
}
