import { ui, listSeparator } from "./i18n";
import { useState } from "react";
import { REACTIONS, reacted } from "../shared/comments.js";
import { FilePreview } from "./FilePreview";
import { fileUrl } from "./attachmentTransfer";
import { dispatch, type Ctx } from "./commands";
import { getVisitor } from "./Mention";
import { I } from "./icons";
import { Popover } from "./ui";
import type { CommentItem, FileRef } from "./types";
import type { WorkbookController } from "./workbook";

export function CommentImages({ ctl, images }: { ctl: WorkbookController; images: FileRef[] }) {
  const [preview, setPreview] = useState<FileRef | null>(null);
  return <div className="comment-photos" onClick={(e) => e.stopPropagation()}>
    {images.map((f, i) => <button className="comment-photo" aria-label={ui("预览图片 {0}", f.name)} key={i} onClick={() => setPreview(f)}>
      <img loading="lazy" src={fileUrl(ctl, f)} alt={f.name} />
    </button>)}
    {preview && <FilePreview ctl={ctl} file={preview} onClose={() => setPreview(null)} />}
  </div>;
}

type Props = { ctx: Ctx; sheet: string; cell: string; threadId: string; item: CommentItem; picker?: boolean };
export function CommentReactions({ ctx, sheet, cell, threadId, item, picker }: Props) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const me = getVisitor();
  const actors = (emoji: string) => item.reactions?.filter((r) => r.emoji === emoji) ?? [];
  const mine = (emoji: string) => actors(emoji).some((r) => reacted(r, me));
  const toggle = (emoji: string) => {
    setAnchor(null);
    dispatch(ctx, [{ type: "comment", action: "react", sheet, cell, threadId, itemId: item.id,
      emoji, active: !mine(emoji) }], { undoable: false });
  };
  if (picker) {
    if (ctx.ctl.readOnly) return null;
    return <>
      <button className="icon-btn mini" aria-label={ui("添加表情回应")} data-tip={ui("添加表情回应")} aria-expanded={!!anchor}
        onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}><I.smile size={15} /></button>
      {anchor && <Popover anchor={anchor} placement="bottom-end" onClose={() => setAnchor(null)}>
        <div className="reaction-picker" role="group" aria-label={ui("选择表情")}>
          {REACTIONS.map((emoji) => <button key={emoji} aria-label={ui("回应 {0}", emoji)} aria-pressed={mine(emoji)}
            onClick={() => toggle(emoji)}>{emoji}</button>)}
        </div>
      </Popover>}
    </>;
  }
  if (!item.reactions?.length) return null;
  return <div className="comment-reactions">
    {REACTIONS.map((emoji) => {
      const list = actors(emoji);
      if (!list.length) return null;
      return <button key={emoji} aria-pressed={mine(emoji)} title={list.map((r) => r.by.label).join(listSeparator)}
        disabled={ctx.ctl.readOnly} onClick={() => toggle(emoji)} aria-label={ui("{0} {1} 人回应", emoji, list.length)}>
        {emoji} <span>{list.length}</span>
      </button>;
    })}
  </div>;
}
