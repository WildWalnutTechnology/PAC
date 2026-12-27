/** Authenticated PAC App routes. GET models, POST all other operations. */
export const LLM_API = {
  models: "/pac/llm/v1/models",
  chat: "/pac/llm/v1/chat/completions",
  image: "/pac/llm/v1/images/generations",
  video: "/pac/llm/v1/videos/generations",
  audio: "/pac/llm/v1/audio/generations",
  status: "/pac/llm/v1/media/status",
  upload: "/pac/llm/v1/media/upload",
  embeddings: "/pac/llm/v1/embeddings",
  rerank: "/pac/llm/v1/rerank",
} as const;

export const MEDIA_GENERATION = {
  /** GET MediaGenerationInfo, PUT MediaGenerationUpdate -> MediaGenerationInfo */
  preferences: "/pac/media-generation/preferences",
  /** Session-only personal balance. PAC accounts use the existing shared credit APIs. */
  balance: "/pac/media-generation/balance",
} as const;

export type MediaKind = "image" | "video" | "audio";
export type MediaTool = "codex" | "antigravity" | "router";

/** Only images have a tool order. An empty list or a null model disables that kind. */
export interface MediaGenerationPreferences {
  image: MediaTool[];
  imageModel: string;
  videoModel: string | null;
  audioModel: string | null;
}

export interface MediaGenerationUpdate {
  /** Opaque revision from the last read. Stale writes fail with 409. */
  revision: string;
  preferences: MediaGenerationPreferences;
}

/** Price for the text-only default. A supplier freeze is separate from the charge. */
export interface MediaGenerationPrice {
  usd: number;
  unit: "image" | "second" | "generation" | "unit" | "millionTokens" | "imageCap";
  seconds?: number;
  freezeUsd?: number;
}

export type MediaGenerationBalance =
  | { state: "ready"; availableUsd: number; frozenUsd: number }
  | { state: "permission" | "unavailable" };

export interface MediaGenerationInfo extends MediaGenerationUpdate {
  billingSource?: "pac" | "sunra" | "none";
  models: {
    id: string;
    kind: MediaKind;
    available: boolean;
    price?: MediaGenerationPrice;
    /** Kept for clients that only display music prices. */
    usdPerGeneration?: number;
  }[];
  installed: { codex: boolean; antigravity: boolean };
  routerAvailable: boolean;
}

export const DEFAULT_MEDIA_GENERATION: MediaGenerationPreferences = {
  image: ["codex", "antigravity", "router"],
  imageModel: "gemini-nano-banana-3",
  videoModel: "veo-3.1-lite",
  audioModel: "suno-v6.1",
};
