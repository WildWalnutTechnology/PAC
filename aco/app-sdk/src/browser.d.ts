export interface PacAppSelection {
  kind: string;
  ids: string[];
  summary?: string;
  sheetId?: string;
  /** Saved workbook version or SHA-256 of the live document body. */
  revision?: number | string;
}

export interface PacAppContextReport {
  appId?: string;
  target?: string;
  title?: string;
  page?: string;
  url?: string;
  selection?: PacAppSelection;
}

export interface PacAppAskAgentInput {
  prompt?: string;
  target?: string;
  title?: string;
  selection?: PacAppSelection;
}

export interface PacAppSource {
  appId: "pac.docs" | "pac.sheets" | "pac.calendar";
  id: string;
  revision?: number | string;
  sheetId?: string;
  range?: string;
}

export declare function appSource(value: unknown): PacAppSource | null;

export interface PacAppBridge {
  announceReady(options?: { navigate?: boolean }): boolean;
  reportContext(context: PacAppContextReport): void;
  askAgent(input?: PacAppAskAgentInput): boolean;
  openSource(input: PacAppSource): boolean;
  requestExternalMcp(): boolean;
  onNavigate(listener: (target: string | null) => void): () => void;
  dispose(): void;
}

export declare function createPacAppBridge(options?: {
  appId?: string;
  debounceMs?: number;
}): PacAppBridge;

/** Base for copying object references, never the frame's session URL. */
export function appLinkBase(appId: string, page?: Window): string;

/** Offers a static copy to the iOS print or save panel. False means use browser printing. */
export function printOnDevice(root: HTMLElement | null, options: {
  name: string;
  mode: "pdf" | "print";
  css: string;
  title?: string;
  omit?: string;
  paper?: { width: number; height: number };
}): boolean;
