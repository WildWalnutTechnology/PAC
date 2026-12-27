// 使用同一网格、行列坐标与条件格式预览引用范围，不开启第二个编辑会话。
import { useEffect, useMemo, useRef, type ComponentProps } from "react";
import { createCondStyleLookup } from "../shared/condition.js";
import { formatRange } from "../shared/formula.js";
import { parseSelectionAddress } from "../shared/model.js";
import { Grid, type GridHandle } from "./Grid";
import { useDark } from "./theme";
import { SheetLayout } from "./layout";
import type { Rect, Sheet, Value } from "./types";
import type { RuleEvaluator } from "./workbook";

const ignore = () => {};
const first = { c0: 0, r0: 0, c1: 0, r1: 0 };

type PreviewProps = Pick<ComponentProps<typeof Grid>, "sheet" | "layout" | "zoom" | "values" | "condStyles" | "sel" | "onSelect">
  & Partial<Pick<ComponentProps<typeof Grid>, "pointMode" | "onPickRef" | "onZoom" | "findMatches">>;

export function ReadOnlyGrid({ gridRef, findMatches = [], ...props }: PreviewProps & { gridRef?: React.Ref<GridHandle> }) {
  // 对话框与主编辑器分开挂载。媒介查询变化时单独重绘预览，保留选区和滚动位置。
  useDark();
  return (
    <Grid ref={gridRef} pointMode={false} onPickRef={ignore} onZoom={ignore} {...props} readOnly
      highlights={[]} copyRange={null} presence={[]} findMatches={findMatches} findCurrent={null} editing={null} selectedObject={null}
      onEdit={ignore} onContextMenu={ignore} onFilterButton={ignore} onPivotButton={ignore} onDropdown={ignore} onToggleCheckbox={ignore}
      onFill={ignore} onMoveRange={ignore} onResize={ignore} onAutofit={ignore} onMoveDims={ignore}
      onHoverCell={ignore} onAddRows={ignore} onGroupToggle={ignore} onUnhide={ignore}
      onChartChange={ignore} onChartSelect={ignore} onChartMenu={ignore} onImageChange={ignore}
    />
  );
}

export function RangePreview({ values, reader, sheet, range, change, other = [], reveal }: {
  values: Record<string, Value>; reader?: RuleEvaluator; sheet: Sheet; range: string; change: (value: string) => void; other?: Rect[]; reveal?: string;
}) {
  const grid = useRef<GridHandle>(null);
  const container = useRef<HTMLDivElement>(null);
  // 浮动对象不属于引用区域，给预览保留完整的拖选空间。
  const preview = useMemo(() => ({ ...sheet, charts: [], images: [] }), [sheet]);
  const layout = useMemo(() => new SheetLayout(preview, values, undefined, false, reader), [preview, values, reader]);
  const styles = useMemo(() => createCondStyleLookup(preview, values, reader), [preview, values, reader]);
  const bounds = parseSelectionAddress(range, preview) ?? first;
  const pick = (b: Rect) => change(formatRange(b));
  const lastSheet = useRef("");
  useEffect(() => {
    const changed = sheet.id !== lastSheet.current;
    lastSheet.current = sheet.id;
    const c0 = Math.min(bounds.c0, sheet.cols - 1);
    const r0 = Math.min(bounds.r0, sheet.rows - 1);
    if (!reveal) {
      if (changed) grid.current?.scrollToCell(c0, r0);
      return;
    }
    // 选择名称或旋转屏幕后展示整个范围。手动拖选时由网格接管滚动。
    const area = { c0, r0, c1: Math.min(bounds.c1, sheet.cols - 1), r1: Math.min(bounds.r1, sheet.rows - 1) };
    const show = () => grid.current?.revealRange(area);
    show();
    const resize = new ResizeObserver(show);
    resize.observe(container.current!);
    return () => resize.disconnect();
  }, [sheet.id, reveal, reveal ? range : ""]);
  return (
    <div ref={container} className="import-grid">
      <ReadOnlyGrid gridRef={grid} sheet={preview} layout={layout} zoom={1} values={values} condStyles={styles}
        sel={{ ranges: [...other, bounds], active: { c: bounds.c0, r: bounds.r0 } }} pointMode
        onPickRef={(b, phase) => { if (phase !== "end") pick(b); }}
        onSelect={(s, opts) => { if (!opts?.done) pick(s.ranges[0]); }}
      />
    </div>
  );
}
