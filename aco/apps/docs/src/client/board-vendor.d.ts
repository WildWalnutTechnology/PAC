// vendored Drawnix 只做 Vite 转译，不参与 docs 主线的严格类型检查（与原 pac.board 一致）。
declare module "@drawnix/drawnix" {
  import type { ComponentType } from "react";
  type BoardData = import("./boardSeed.js").EmbeddedBoardData;
  export const Drawnix: ComponentType<{
    value: BoardData["children"];
    viewport?: BoardData["viewport"];
    theme?: BoardData["theme"];
    initialLanguage?: string;
    initialToolState?: { pointer: string };
    tutorial?: boolean;
    afterInit?: (board: import("@plait/core").PlaitBoard) => void;
    onChange: (data: BoardData) => void;
    onValueChange?: () => void;
    onThemeChange?: () => void;
  }>;
}
