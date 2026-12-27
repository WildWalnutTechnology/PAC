// 新建画板 / 思维导图块的初始数据。结构沿用 Plait（pac.board 也用这套元素模型）。

export { createMindmapData, createMindnoteData } from "./mindmap/model.js";

export type EmbeddedBoardData = {
  children: any[];
  viewport?: any;
  theme?: any;
};

export function createWhiteboardData(): EmbeddedBoardData {
  return { children: [] };
}
