import type { AppImageModel } from "./appImages.ts";
import type { MediaTool } from "./llm.ts";

/** Same-origin, owner-only endpoints on the built-in Art window. */
export const APP_ART_PATH = "~pac/art";

export interface ArtAgent {
  instanceId: string;
  name: string;
  models: string[];
  defaultModel: string;
  preferred: boolean;
}

export interface ArtImageModel extends AppImageModel {
  modes?: string[];
  sizes?: string[];
  qualities?: string[];
  imageHolds?: Record<string, number>;
  editPerImage?: number;
  editFromFirst?: boolean;
  upscaleHold?: number;
  maskHold?: number;
  mask?: boolean;
  markup?: boolean;
  thinkingLevels?: string[];
  formats?: string[];
  backgrounds?: string[];
  negativePrompt?: boolean;
  seed?: boolean;
  promptExpansion?: boolean;
}
export interface ArtVideoModel {
  model: string;
  modes: string[];
  ratios: string[];
  frameRatios?: string[];
  optionalReferencePrompt?: boolean;
  durations: number[];
  resolutions: string[];
  usdPerSecond?: Record<string, number>;
  defaultResolution?: string;
  defaultDuration?: number;
  upTo?: boolean;
  auto?: boolean;
  audioRates?: Record<string, number>;
  audio?: boolean;
  audioDefault?: boolean;
  maxReferenceImages?: number;
  maxReferenceVideos?: number;
  maxReferenceAudios?: number;
  refSeconds?: number;
  refDurations?: number[];
  extendSeconds?: number;
  inputVideoCap?: number;
  videoInputHolds?: Record<string, number>;
  videoOutputRates?: Record<string, number>;
  draft?: boolean;
  formats?: string[];
  promptExpansion?: boolean;
  thinking?: boolean;
  multiShots?: boolean;
  speeds?: string[];
  watermark?: boolean;
  returnLastFrame?: boolean;
  taskTypes?: string[];
  negativePrompt?: boolean;
  seed?: boolean;
}

export interface ArtMedia {
  revision: string;
  image: {
    order: MediaTool[];
    installed: { codex: boolean; antigravity: boolean };
    model: string;
    router?: ArtImageModel;
    /** Only present on hosts with per-request model selection enabled. */
    models?: ArtImageModel[];
  };
  video: ArtVideoModel | null;
  videoModels?: ArtVideoModel[];
}

export interface ArtCatalog extends ArtMedia {
  agents: ArtAgent[];
}

export interface ArtRender {
  revision: string;
  kind: "image" | "video";
  prompt: string;
  /** Pin only this generation. The account's configured tool must be enabled. */
  model?: string;
  tool?: MediaTool;
  ratio?: string;
  resolution?: string;
  duration?: number | "auto";
  mode?: string;
  audio?: boolean;
  quality?: string;
  size?: string;
  background?: string;
  format?: string;
  negativePrompt?: string;
  seed?: number;
  promptExpansion?: boolean;
  thinkingLevel?: string;
  thinking?: boolean;
  multiShots?: boolean;
  speed?: string;
  watermark?: boolean;
  returnLastFrame?: boolean;
  taskType?: string;
  draft?: boolean;
  /** An opaque, owner-scoped PAC job, never the provider draft handle. */
  draftJob?: string;
  /** Inline images or one-time ACO upload receipts only. */
  references?: string[];
  mask?: string;
  markup?: string;
}
