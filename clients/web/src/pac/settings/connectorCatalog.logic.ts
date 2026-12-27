import type { McpPresetCategory } from "@t3tools/pac-contracts";

/** 连接器 catalog: sections, the 推荐 row and the filter chips (pure, tested). */

export const CATALOG_CATEGORIES: readonly McpPresetCategory[] = [
  "work",
  "google",
  "design",
  "dev",
  "data",
  "business",
  "finance",
  "knowledge",
  "life",
];

export type CatalogFilter = "all" | "connected" | McpPresetCategory;

/** Shown under 为你推荐 while nothing is filtered, first ones that are not connected yet. */
export const RECOMMENDED_PRESETS: readonly string[] = [
  "notion",
  "gmail",
  "github",
  "google-drive",
  "slack",
  "google-calendar",
  "linear",
  "figma",
  "canva",
  "stripe",
];
export const RECOMMENDED_COUNT = 6;

/** Rows per section in the 全部 view before 查看全部. */
export const SECTION_PREVIEW = 6;

interface CatalogPreset {
  readonly id: string;
  readonly category: McpPresetCategory;
}

export interface CatalogSection<P> {
  readonly category: McpPresetCategory;
  readonly presets: P[];
  /** Presets in the section before trimming to SECTION_PREVIEW. */
  readonly total: number;
}

/**
 * Sections to show for a filter. `presets` is already narrowed by the search; while a search
 * runs every match is shown, otherwise 全部 trims each section to SECTION_PREVIEW.
 */
export function catalogSections<P extends CatalogPreset>(
  presets: ReadonlyArray<P>,
  filter: CatalogFilter,
  searching: boolean,
): CatalogSection<P>[] {
  if (filter === "connected") return [];
  const categories = filter === "all" ? CATALOG_CATEGORIES : [filter];
  return categories.flatMap((category) => {
    const inCategory = presets.filter((preset) => preset.category === category);
    if (inCategory.length === 0) return [];
    const trim = filter === "all" && !searching;
    return [
      {
        category,
        presets: trim ? inCategory.slice(0, SECTION_PREVIEW) : inCategory,
        total: inCategory.length,
      },
    ];
  });
}

/** 为你推荐: the first RECOMMENDED_COUNT recommended presets that are not connected. */
export function recommendedPresets<P extends CatalogPreset>(
  presets: ReadonlyArray<P>,
  connected: ReadonlySet<string>,
): P[] {
  return RECOMMENDED_PRESETS.filter((id) => !connected.has(id))
    .map((id) => presets.find((preset) => preset.id === id))
    .filter((preset): preset is P => preset !== undefined)
    .slice(0, RECOMMENDED_COUNT);
}

/** Count per chip, for the chips' labels. */
export function categoryCounts<P extends CatalogPreset>(
  presets: ReadonlyArray<P>,
): Record<McpPresetCategory, number> {
  const counts = Object.fromEntries(CATALOG_CATEGORIES.map((category) => [category, 0])) as Record<
    McpPresetCategory,
    number
  >;
  for (const preset of presets) counts[preset.category] += 1;
  return counts;
}
