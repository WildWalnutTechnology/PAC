// noVNC ships plain JavaScript; this is the part of its RFB client the Agent 电脑 window uses.
declare module "@novnc/novnc" {
  export default class RFB extends EventTarget {
    constructor(
      target: HTMLElement,
      urlOrChannel: string | WebSocket,
      options?: { readonly shared?: boolean; readonly wsProtocols?: ReadonlyArray<string> },
    );
    scaleViewport: boolean;
    qualityLevel: number;
    background: string;
    viewOnly: boolean;
    resizeSession: boolean;
    focusOnClick: boolean;
    disconnect(): void;
    focus(): void;
    sendKey(keysym: number, code: string | null, down?: boolean): void;
    clipboardPasteFrom(text: string): void;
  }
}
