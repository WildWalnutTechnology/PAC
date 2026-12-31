export type Raw = number | string | boolean;
export type Value = number | string | boolean | null;

export type Line = { c: string; s: "thin" | "medium" | "thick" | "dashed" | "dotted" | "double" };

export type FileRef = { id: string; name: string; size: number; type: string };
export type Style = {
  ff?: string;
  fs?: number;
  b?: boolean;
  i?: boolean;
  u?: boolean;
  s?: boolean;
  fc?: string;
  bg?: string;
  ha?: "left" | "center" | "right";
  va?: "top" | "middle" | "bottom";
  wrap?: "overflow" | "wrap" | "clip";
  nf?: string;
  quotePrefix?: boolean;
  bt?: Line;
  br?: Line;
  bb?: Line;
  bl?: Line;
  link?: string;
  rot?: number;
  vt?: boolean;
  runs?: Run[];
  img?: string;
  imgSize?: { w: number; h: number };
  files?: FileRef[];
  remind?: { id?: string; at: string; users: string[]; accounts?: Visitor[]; note: string; on: boolean; sentAt?: string };
};

export type Run = { start: number; end: number; b?: boolean; i?: boolean; u?: boolean; s?: boolean; fc?: string };

export type MentionTarget = Visitor & { start: number };
export type CommentNotice = {
  sheet: string; cell: string; threadId: string; itemId: string; version: number;
  kind: "mention" | "comment" | "reply" | "reaction"; actor: string; emoji: string;
};
export type CommentItem = {
  id: string; author: string; by?: Pick<Visitor, "kind" | "id">;
  text: string; at: string; editedAt?: string; mentions?: string[];
  targets?: MentionTarget[];
  images?: FileRef[];
  reactions?: { emoji: string; by: Visitor }[];
};
export type Thread = { id: string; resolved?: boolean; items: CommentItem[] };

export type ListOption = { value: string; color: string };
export type Rule =
  | { kind: "list"; options: ListOption[]; multiple?: boolean; source?: string; strict?: boolean; help?: string; noColor?: boolean; hideArrow?: boolean }
  | { kind: "checkbox"; strict?: boolean; help?: string; valueType?: "boolean" }
  | { kind: "number" | "date" | "textLength"; op: string; a?: number | string; b?: number | string; strict?: boolean; picker?: boolean };
export type Validation = { id: string; range: string; rule: Rule };

export type CondRule = {
  kind: string; op?: string; formula?: string; a?: string | number; b?: string | number;
  n?: number; percent?: boolean; bottom?: boolean; below?: boolean; when?: string;
  minType?: string; minValue?: number; maxType?: string; maxValue?: number; midType?: string; midValue?: number;
  colors?: string[]; color?: string; negColor?: string; fill?: string; barOnly?: boolean;
  set?: string; iconOnly?: boolean; reverse?: boolean; thresholds?: { type: string; value: number }[];
};
export type CondFormat = { id: string; range: string; rule: CondRule; style: Partial<Style> };

export type ChartSeriesStyle = {
  color?: string;
  type?: "column" | "line" | "area" | "scatter";
  axis?: "left" | "right";
  aggregation?: Aggregation;
  hidden?: boolean;
  label?: string;
};
export type Chart = {
  sourceSheet?: string | null;
  id: string;
  type: "column" | "bar" | "line" | "area" | "pie" | "scatter" | "donut" | "bubble" | "combo" | "radar" | "wordcloud" | "funnel" | "pareto" | "waterfall";
  range: string;
  title: string;
  snapshot?: { categories: string[]; series: { name: string; values: (number | null)[] }[] };
  x: number;
  y: number;
  w: number;
  h: number;
  options?: {
    legend?: "bottom" | "right" | "top" | "none";
    stacked?: boolean | "none" | "normal" | "percent";
    paretoLimit?: number;
    paretoColor?: string;
    gapWidth?: number;
    markerShape?: "circle" | "square" | "diamond" | "triangle";
    markerSize?: number;
    lineWidth?: number;
    labels?: boolean;
    seriesInRows?: boolean;
    headerRow?: boolean;
    categoryColumn?: boolean;
    labelAsText?: boolean;
    aggregation?: Aggregation;
    showTitle?: boolean;
    subtitle?: string;
    background?: string;
    textColor?: string;
    fontSize?: number;
    titleSize?: number;
    gridlines?: boolean;
    axes?: boolean;
    markers?: boolean;
    theme?: string;
    labelAngle?: number;
    lineType?: "straight" | "smooth" | "step";
    xTitle?: string;
    yTitle?: string;
    yMin?: number;
    yMax?: number;
    showXLabels?: boolean;
    showYLabels?: boolean;
    reverse?: boolean;
    empty?: "gap" | "zero" | "connect";
    showHidden?: boolean;
    aggregate?: boolean;
    series?: Record<string, ChartSeriesStyle>;
    fields?: Record<string, ChartSeriesStyle & { nameRef?: string }>;
  };
};
export type Aggregation = "sum" | "average" | "count" | "max" | "min" | "median";
export type Img = { id: string; src: string; x: number; y: number; w: number; h: number };

export type FilterTerm = { op: string; a?: string; b?: string };
export type Criteria = { values?: string[]; cond?: FilterTerm & { date?: boolean; join?: "and" | "or"; second?: FilterTerm }; color?: { kind: "bg" | "fc"; value: string; conditional?: boolean } };

export type Protection = { owner?: string; ownerIdentity?: Visitor; editors?: string[]; editorAccounts?: Visitor[]; note: string };
export type RangeName = { name: string; range: string; scope?: string; hidden?: boolean };

export type Sheet = {
  namedRanges?: RangeName[];
  id: string;
  name: string;
  color?: string;
  hidden?: boolean;
  gridlines: boolean;
  rows: number;
  cols: number;
  cells: Record<string, Raw>;
  styles: Record<string, Style>;
  comments: Record<string, Thread>;
  merges: string[];
  colWidths: Record<number, number>;
  rowHeights: Record<number, number>;
  hiddenRows: number[];
  hiddenCols: number[];
  frozen: { rows: number; cols: number };
  filter: { range: string; criteria: Record<string, Criteria> } | null;
  validations: Validation[];
  condFormats: CondFormat[];
  charts: Chart[];
  images: Img[];
  protected: (Protection & { id: string; range: string })[];
  protectSheet?: Protection;
  groups: { rows: Group[]; cols: Group[] };
  pivot?: Pivot;
  pivots?: (Pivot & { id: string; out?: string })[];
  filterViews: FilterView[];
  sparklines?: Sparkline[];
};

export type SparkAxis = number | "auto" | "group";
export type Sparkline = {
  id: string; group: string; cell: string; range: string;
  type: "line" | "column" | "winloss"; color: string;
  markers?: { high?: string; low?: string; first?: string; last?: string; negative?: string; all?: string };
  min?: SparkAxis; max?: SparkAxis; weight?: number;
  axis?: boolean; axisColor?: string; showHidden?: boolean; reverse?: boolean; blanks?: "gap" | "zero" | "span";
};

export type FilterView = { id: string; name: string; range: string; criteria: Record<string, Criteria> };

export type PivotSort = { by: "label" | "value"; order: "asc" | "desc"; valueIndex?: number; group?: string };
export type PivotFieldOptions = {
  sort?: PivotSort;
  importedOrder?: string[];
  sourceCol?: number;
  name?: string;
  date?: "year" | "quarter" | "month" | "yearMonth" | "day";
  num?: { start: number; end?: number; step: number };
  groups?: { id?: string; name: string; items: string[] }[];
};
export type Pivot = {
  locale?: string;
  id?: string;
  out?: string;
  source: { sheet: string; range: string };
  rows: number[];
  cols: number[];
  values: { col: number | string; agg: string; show?: string; name?: string }[];
  filters: Record<string, string[]>;
  conds?: Record<number, NonNullable<Criteria["cond"]> & { date?: boolean }>;
  calc?: { name: string; formula: string; mode: "sum" | "custom" }[];
  fieldOpts?: Record<number, PivotFieldOptions>;
  display?: {
    rowTotal?: boolean; colTotal?: boolean; subtotal?: boolean; colSubtotal?: boolean;
    repeat?: boolean; stacked?: boolean; repeatCols?: boolean; openPanel?: boolean; autoFit?: boolean;
    valuesOnRows?: boolean; columnLabelsBelow?: boolean; reportFilter?: boolean; valueLabel?: string; totalLabel?: string; totalPrefix?: string;
    typedLabels?: boolean; emptyLabel?: string;
  };
  at?: string;
};

export type Group = { start: number; end: number; collapsed: boolean };

export type Visitor = { kind: string; id: string; label: string };
export type WorkbookSettings = Partial<Record<"copy" | "export", "everyone" | "owner">>;

export type Workbook = {
  id: string;
  settings?: WorkbookSettings;
  title: string;
  starred?: boolean;
  sheets: Sheet[];
  version: number;
  updatedAt: string;
  updatedBy?: Visitor;
  createdAt?: string;
  createdBy?: Visitor;
};

export type Summary = {
  id: string;
  size?: number;
  settings?: WorkbookSettings;
  title: string;
  version: number;
  updatedAt: string;
  updatedBy?: Visitor;
  createdAt?: string;
  createdBy?: Visitor;
  starred: boolean;
  deletedAt: string | null;
  viewedAt: string | null;
  sheets: string[];
};

export type Op = { type: string; sheet?: string; [k: string]: unknown };

export type Rect = { c0: number; r0: number; c1: number; r1: number };
export type DuplicatePreview = { bounds: Rect; rows: Set<number> };
export type Cell = { c: number; r: number };
export type Selection = { ranges: Rect[]; active: Cell };

export type Presence = { clientId: string; color: string; name: string; kind: string; visitorId?: string; sheet: string | null; sel: Rect | null; editing: boolean; at: number };
