// 共享 schema：客户端编辑器和服务端（markdown 转换、块操作、Yjs 读写）用同一份
// ProseMirror schema。只放与文档结构相关的东西，UI 专用的扩展（光标、拖拽、菜单）
// 在客户端追加。

import { getSchema } from "@tiptap/core";
import { StarterKit } from "@tiptap/starter-kit";
import { CodeBlockLowlight } from "@tiptap/extension-code-block-lowlight";
import { TableKit } from "@tiptap/extension-table";
import { TaskList } from "@tiptap/extension-task-list";
import { TaskItem } from "@tiptap/extension-task-item";
import { Highlight } from "@tiptap/extension-highlight";
import { Image } from "@tiptap/extension-image";
import { TextStyle } from "@tiptap/extension-text-style";
import { Color } from "@tiptap/extension-color";
import { UniqueID } from "@tiptap/extension-unique-id";
import { MarkdownManager } from "@tiptap/markdown";

import {
  Callout,
  DocMention,
  HtmlBlock,
  CommentMark,
  BlockFormat,
  MathBlock,
  MathInline,
  FileBlock,
  Columns,
  Column,
  DateChip,
  UserMention,
  BoardBlock,
  EmbedBlock,
  ButtonBlock,
  CountdownBlock,
  PollBlock,
  EventBlock,
  OkrBlock,
  FormBlock,
  SyncedBlock,
  SuggestInsert,
  SuggestDelete,
  SuggestFormat,
  SuggestBlockAttr,
  LinkCard,
} from "./nodes.js";
import { TocBlock, TimelineBlock, GlossaryBlock, TranslateBlock } from "./nodes2.js";
import { SheetBlock, SheetRef } from "./nodes3.js";
import { SubpagesBlock } from "./nodes4.js";

export const BLOCK_ID_ATTR = "block-id";

// 有块 id 的顶层节点类型（MCP 块操作寻址的对象）。
export const ID_TYPES = [
  "paragraph",
  "heading",
  "blockquote",
  "codeBlock",
  "bulletList",
  "orderedList",
  "taskList",
  "listItem",
  "taskItem",
  "table",
  "tableRow",
  "tableCell",
  "tableHeader",
  "image",
  "horizontalRule",
  "callout",
  "htmlBlock",
  "mathBlock",
  "fileBlock",
  "columns",
  "column",
  "boardBlock",
  "embedBlock",
  "buttonBlock",
  "countdownBlock",
  "pollBlock",
  "eventBlock",
  "okrBlock",
  "formBlock",
  "syncedBlock",
  "linkCard",
  "tocBlock",
  "timelineBlock",
  "glossaryBlock",
  "translateBlock",
  "sheetBlock",
  "subpagesBlock",
];

export function sharedExtensions({
  callout = Callout,
  board = BoardBlock,
  tables = [TableKit.configure({ table: { resizable: true } })],
} = {}) {
  return [
    StarterKit.configure({
      heading: { levels: [1, 2, 3, 4, 5, 6] },
      codeBlock: false, // 换成带 lowlight 高亮的版本
      link: { openOnClick: false },
      undoRedo: false, // 协同用 y-undo
    }),
    CodeBlockLowlight,
    ...tables,
    TaskList,
    TaskItem.configure({ nested: true }),
    Highlight.configure({ multicolor: true }),
    Image.configure({
      resize: { enabled: true, directions: ["left", "right"], minWidth: 80, alwaysPreserveAspectRatio: true },
    }),
    TextStyle,
    Color,
    UniqueID.configure({ attributeName: BLOCK_ID_ATTR, types: ID_TYPES }),
    callout,
    DocMention,
    HtmlBlock,
    CommentMark,
    BlockFormat,
    MathBlock,
    MathInline,
    FileBlock,
    Columns,
    Column,
    DateChip,
    UserMention,
    board,
    EmbedBlock,
    ButtonBlock,
    CountdownBlock,
    PollBlock,
    EventBlock,
    OkrBlock,
    FormBlock,
    SyncedBlock,
    TocBlock,
    TimelineBlock,
    GlossaryBlock,
    TranslateBlock,
    SheetBlock,
    SubpagesBlock,
    SheetRef,
    SuggestInsert,
    SuggestDelete,
    SuggestFormat,
    SuggestBlockAttr,
    LinkCard,
  ];
}

let _schema;
export function schema() {
  if (!_schema) _schema = getSchema(sharedExtensions());
  return _schema;
}

let _md;
export function markdown() {
  if (!_md) _md = new MarkdownManager({ extensions: sharedExtensions() });
  return _md;
}
