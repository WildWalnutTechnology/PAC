import { ui } from "./i18n";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { shiftTargets } from "../shared/commentMentions.js";
import { COMMENT_IMAGES, commentImageType } from "../shared/comments.js";
import { fileUrl, uploadFile } from "./attachmentTransfer";
import { MentionText } from "./Mention";
import { I } from "./icons";
import { dismissToast, toast } from "./ui";
import type { FileRef, MentionTarget } from "./types";
import type { WorkbookController } from "./workbook";

type Photo = File | FileRef;
export type CommentDraft = { text: string; images: Photo[]; targets?: MentionTarget[] };
export const emptyDraft: CommentDraft = { text: "", images: [] };

function DraftPhoto({ ctl, photo, remove }: { ctl: WorkbookController; photo: Photo; remove: () => void }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    if ("id" in photo) {
      setUrl(fileUrl(ctl, photo));
      return;
    }
    const object = URL.createObjectURL(photo);
    setUrl(object);
    return () => URL.revokeObjectURL(object);
  }, [photo, ctl]);
  return <span className="comment-photo">
    {url && <img alt={photo.name} src={url} />}
    <button className="comment-photo-remove" onClick={remove} aria-label={ui("移除图片 {0}", photo.name)}><I.close size={12} /></button>
  </span>;
}

type Props = {
  ctl: WorkbookController;
  action: "发送" | "回复" | "保存";
  placeholder: string;
  draft: CommentDraft;
  change: (draft: CommentDraft) => void;
  send: (text: string, images: FileRef[], targets?: MentionTarget[]) => void;
  onCancel?: () => void;
  error?: string;
};

// 编辑时只保留浏览器文件引用。发送才上传，失败时保留已传好的附件，避免重试重复占用空间。
export function CommentInput(props: Props) {
  const { ctl, action, placeholder, draft, change, onCancel, error } = props;
  const { text, images } = draft;
  const latest = useRef(props);
  const controller = useRef<AbortController | null>(null);
  const failure = useRef<number | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState("");
  const ready = !!(text.trim() || images.length);
  const compact = action === "回复";
  useLayoutEffect(() => { latest.current = props; });
  useLayoutEffect(() => () => { controller.current?.abort(); }, []);

  const add = (files: File[]) => {
    if (!files.length || controller.current) return;
    if (images.length + files.length > COMMENT_IMAGES) {
      toast(ui("每条留言最多添加 {0} 张图片", COMMENT_IMAGES), "error");
      return;
    }
    for (const file of files) {
      if (!commentImageType(file.type) || !file.size || file.size > 20 * 1048576) {
        toast(ui("请选择 20 MB 以内的 PNG、JPG、GIF、WebP 或 BMP 图片"), "error");
        return;
      }
    }
    change({ ...draft, images: [...images, ...files] });
  };
  const submit = async () => {
    if (!ready || error || controller.current || ctl.readOnly) return;
    if (failure.current !== null) {
      dismissToast(failure.current);
      failure.current = null;
    }
    const abort = new AbortController();
    controller.current = abort;
    const uploaded: FileRef[] = [];
    try {
      for (const photo of images) {
        if ("id" in photo) uploaded.push(photo);
        else {
          setProgress(ui("上传 {0}/{1}", uploaded.length + 1, images.length));
          const preview = new Image();
          preview.src = URL.createObjectURL(photo);
          try {
            await preview.decode();
          } catch {
            throw new Error(ui("无法读取图片「{0}」，请移除后重新添加", photo.name));
          } finally {
            URL.revokeObjectURL(preview.src);
          }
          if (abort.signal.aborted) return;
          uploaded.push(await uploadFile(ctl, photo, abort.signal));
          if (abort.signal.aborted) return;
          latest.current.change({ ...draft, images: [...uploaded, ...images.slice(uploaded.length)] });
        }
      }
      if (!latest.current.error && !ctl.readOnly) latest.current.send(text, uploaded, draft.targets);
    } catch (e) {
      if (!abort.signal.aborted) failure.current = toast(e instanceof Error ? e.message : ui("图片上传失败，请重试"), "error");
    } finally {
      controller.current = null;
      if (!abort.signal.aborted) setProgress("");
    }
  };
  return (
    <fieldset className={"comment-input" + (compact ? " compact" : "")} disabled={!!progress} aria-busy={!!progress}
      onPasteCapture={(e) => {
        const files = Array.from(e.clipboardData.files);
        if (!files.length) return;
        e.preventDefault();
        e.stopPropagation();
        add(files);
      }}>
      <MentionText ctl={ctl} multiline={!compact} autoFocus={!compact} placeholder={placeholder}
        value={text} identify onChange={(v, picked, caret) => {
          const targets = shiftTargets(text, v, draft.targets, picked, caret);
          change({ text: v, images, ...(targets.length ? { targets } : {}) });
        }} onSubmit={() => void submit()} />
      {!!images.length && <div className="comment-photos">
        {images.map((photo, i) => <DraftPhoto key={i} ctl={ctl} photo={photo}
          remove={() => change({ ...draft, images: images.filter((_, j) => j !== i) })} />)}
      </div>}
      {error && <div className="field-error">{error}</div>}
      <div className={compact ? "reply-buttons" : "panel-foot"}>
        <input hidden type="file" accept="image/png,image/jpeg,image/gif,image/webp,image/bmp" multiple ref={input}
          onChange={(e) => { add(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
        <button className="icon-btn" aria-label={ui("添加图片")} data-tip={ui("添加图片")} disabled={images.length >= COMMENT_IMAGES}
          onClick={() => input.current?.click()}><I.image size={16} /></button>
        {!compact && <span className="tb-flex" />}
        {onCancel && <button className="btn" onClick={onCancel}>{ui("取消")}</button>}
        {(!compact || ready) && <button className={compact ? "link-btn" : "btn primary"}
          onClick={() => void submit()} disabled={!ready || !!error}>{progress || ui(action)}</button>}
      </div>
    </fieldset>
  );
}
