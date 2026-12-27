import { ui } from "./i18n";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { refName } from "../shared/formula.js";
import { imageAt } from "./formulaFeedback";
import { imageSource } from "../shared/imageSource.js";
import { dispatch, single, type Ctx } from "./commands";
import { acceptImages, readPicture, type Picture } from "./imageFiles";
import {
  cellImageRefs, floatingImage, floatingPlans, imageCell, placeAsFloating, placeInCells,
  prepareCellPicture, toCellPlans, type GridPoint, type ImagePlan,
} from "./imagePlacement";
import { PictureDialog } from "./PictureDialog";
import { PictureViewer } from "./PictureViewer";
import { showDialog, toast } from "./ui";
import type { Img, Op } from "./types";

type View = { src: string; name: string; remove?: () => boolean };

export function usePictures(ctx: Ctx, select: (ids: string[]) => void, focus: () => void) {
  const { ctl, sheet, layout, sel } = ctx;
  const latest = useRef<Ctx | null>(ctx);
  const busy = useRef(false);
  const [loading, setLoading] = useState(false);
  const [view, setView] = useState<View | null>(null);
  const currentSheet = ctl.sheet(sheet.id);
  const version = ctl.base.version;
  useLayoutEffect(() => {
    latest.current = ctx;
    return () => { latest.current = null; };
  });
  useEffect(() => { setView(null); }, [sheet.id]);
  const valid = () => {
    if (!latest.current) return false;
    if (ctl !== latest.current.ctl || sheet.id !== latest.current.sheet.id || currentSheet !== ctl.sheet(sheet.id) ||
        version !== ctl.base.version || layout !== latest.current.layout) {
      toast(ui("表格已变化，请重新核对图片和位置"), "info");
      return false;
    }
    return true;
  };
  const commit = (ops: Op[], label: string) => valid() && dispatch(ctx, ops, { label, requireUnchanged: true });

  const remove = (images: Img[]) => {
    if (!images.length || !commit(images.map(({ id }) => ({ type: "image", sheet: sheet.id, action: "remove", id })), ui("删除图片"))) return false;
    select([]);
    focus();
    return true;
  };

  const erase = (point: GridPoint) => {
    const ref = refName(point.c, point.r);
    return commit([{ type: "setCells", sheet: sheet.id, cells: {}, styles: { [ref]: { img: null } } }], ui("删除单元格图片"));
  };
  const viewCell = (point: GridPoint = sel.active) => {
    point = imageCell(ctx, point);
    const ref = refName(point.c, point.r);
    const src = imageSource(sheet.styles[ref]?.img || imageAt(layout.values, ref)?.src);
    if (!src) return toast(ui("图片不可用"), "error");
    setView({ src, name: ui("{0} · 单元格图片", ref), remove: sheet.styles[ref]?.img ? () => erase(point) : undefined });
  };
  const viewFloating = (id: string) => {
    const img = sheet.images.find((item) => item.id === id);
    if (!img || !imageSource(img.src)) return toast(ui("图片不可用"), "error");
    setView({ src: img.src, name: ui("浮动图片"), remove: () => remove([img]) });
  };

  const apply = (plans: ImagePlan[], mode: "cells" | "floating" | "insert") => {
    if (!plans.length) return;
    if (mode === "floating") {
      const { ops, images } = placeAsFloating(ctx, plans);
      if (!commit(ops, ui("转为浮动图片"))) return;
      select(images.map((i) => i.id));
    } else {
      const label = mode === "cells" ? ui("转为单元格图片") : ui("插入单元格图片");
      if (!commit(placeInCells(ctx, plans), label)) return;
      select([]);
      const { c, r } = plans[0].point;
      ctx.setSel(single(c, r));
    }
    if (plans.length > 1) toast(ui("已转换 {0} 张图片", plans.length));
    else if (plans[0].picture.compressed) toast(ui("图片已按比例压缩后插入"), "info");
    focus();
  };
  const insertFloating = (point: GridPoint, picture: Picture) => {
    const item = floatingImage(ctx, point, picture);
    if (commit([{ type: "image", sheet: sheet.id, action: "add", item }], ui("插入浮动图片"))) {
      select([item.id]);
      if (picture.compressed) toast(ui("图片已按比例压缩后插入"), "info");
      focus();
    }
  };
  const review = (plans: ImagePlan[], mode: "cells" | "floating" | "insert") => {
    if (!plans.length) return toast(ui("所选范围内没有可转换的图片"), "info");
    const first = plans[0];
    if (plans.length === 1 && !first.blocked && !first.occupied) return apply(plans, mode);
    showDialog((close) => <PictureDialog plans={plans} mode={mode} close={close} submit={(items) => apply(items, mode)}
      floatInstead={mode === "insert" ? () => insertFloating(first.point, first.picture) : undefined} />);
  };
  const insertFile = async (file: File, target: GridPoint, floating = false) => {
    if (!valid() || ctl.readOnly) return;
    if (busy.current) return toast(ui("请等待当前图片处理完成"), "info");
    busy.current = true;
    const timer = window.setTimeout(() => { if (latest.current) setLoading(true); }, 180);
    try {
      const picture = await readPicture(file);
      if (!valid()) return;
      const point = imageCell(ctx, target);
      if (floating) insertFloating(point, picture);
      else review([prepareCellPicture(ctx, point, picture)], "insert");
    } catch (error) {
      if (latest.current) toast(error instanceof Error ? error.message : ui("图片读取失败，请重新选择"), "error");
    } finally {
      busy.current = false;
      window.clearTimeout(timer);
      if (latest.current) setLoading(false);
    }
  };
  const pick = (floating: boolean) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = acceptImages;
    input.onchange = () => {
      const file = input.files?.[0];
      if (file) void insertFile(file, sel.active, floating);
    };
    input.click();
  };
  const toCells = (images: Img[]) => review(toCellPlans(ctx, images), "cells");
  const toFloating = (all = false) => review(floatingPlans(ctx, cellImageRefs(ctx, all)), "floating");
  return {
    pick, insertFile, remove, erase, toCells, toFloating, viewCell, viewFloating,
    overlay: <>
      {loading && <div className="picture-loading" role="status">{ui("正在读取图片…")}</div>}
      {view && <PictureViewer ctl={ctl} {...view} close={() => { setView(null); focus(); }} />}
    </>,
  };
}
