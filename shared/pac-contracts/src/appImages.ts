/**
 * Served by the ACO app gateway under an app's own origin, because app containers have no network.
 * GET -> AppImageCatalog. POST a raster request for a job id or an SVG request for markup.
 * Only raster jobs use GET /<id> -> AppImageJob and GET /<id>/file.
 */
export const APP_IMAGES_PATH = "~pac/images";

export interface AppImageModel {
  id: string;
  ratios: string[];
  /** USD per image by output size. Empty when the model has a single size. */
  prices: Record<string, number>;
  defaultResolution: string | null;
  /** USD for the default size. `upTo` marks a ceiling, not the final charge. */
  usd: number | null;
  upTo: boolean;
  maxReferences: number;
}

export interface AppImageCatalog {
  models: AppImageModel[];
  /** Absent on older gateways and when no supported text model is available. */
  svgModel?: string;
  /** The image model chosen in Media generation settings. */
  defaultModel: string;
}

export interface AppSvgRequest {
  kind: "svg";
  model: string;
  prompt: string;
}

export type AppImageSubmission = { id: string } | { svg: string };

export interface AppImageRequest {
  model: string;
  prompt: string;
  ratio: string;
  resolution?: string;
  /** data: URLs of png, jpeg or webp pictures. */
  references?: string[];
}

export interface AppImageJob {
  id: string;
  status: "pending" | "completed" | "failed";
  error?: string;
}
