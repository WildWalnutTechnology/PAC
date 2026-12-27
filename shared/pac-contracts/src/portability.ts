const base = "/pac/system/portability";
const part = (id: string, name: string, offset: number) =>
  `${base}/${encodeURIComponent(id)}/${name}?offset=${offset}`;

export const PORTABILITY = {
  status: base,
  unpack: `${base}/unpack`,
  chunk: (id: string, offset: number) => part(id, "chunk", offset),
  download: (id: string, offset: number) => part(id, "download", offset),
} as const;
export const PORTABILITY_CHUNK_BYTES = 4 * 1024 * 1024;

export interface PacPortabilityJob {
  id: string;
  kind: "export" | "restore" | "source" | "target";
  state:
    | "uploading"
    | "pending"
    | "running"
    | "ready"
    | "complete"
    | "failed"
    | "cancelled"
    | "held";
  phase: string;
  /** For uploads, the end of the durable, gap-free prefix. */
  bytes: number;
  /** Max chunks from the prefix, including the next one. Older workers accept just one. */
  uploadWindow?: number;
  /** Durable chunk offsets beyond a gap, so resuming doesn't send them a second time. */
  received?: readonly number[];
  total?: number;
  fileName?: string;
  fingerprint?: string;
  error?: string;
  skipped?: number;
  updatedAt: string;
}

export interface PacPortabilityStatus {
  supported: boolean;
  job: PacPortabilityJob | null;
}
