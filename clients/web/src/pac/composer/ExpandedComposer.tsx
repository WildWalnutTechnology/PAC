import "./expandedComposer.css";

import { collapseShownMarkdownSource } from "@t3tools/client-runtime/composer-editor/markdown-source";
import { MARKDOWN_SOURCE_MARK } from "@t3tools/client-runtime/composer-editor/rich-text";
import { isActive, useEditorState, type CanCommands, type Editor } from "@tiptap/react";
import {
  BoldIcon,
  CheckIcon,
  EllipsisIcon,
  CodeIcon,
  Heading1Icon,
  Heading2Icon,
  Heading3Icon,
  ItalicIcon,
  ListChecksIcon,
  ListIcon,
  ListOrderedIcon,
  Maximize2Icon,
  Minimize2Icon,
  MinusIcon,
  PilcrowIcon,
  QuoteIcon,
  Redo2Icon,
  SquareCodeIcon,
  StrikethroughIcon,
  Undo2Icon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import { useGT } from "gt-react";
import { useState, type RefObject } from "react";

import type { ComposerPromptEditorHandle } from "~/components/ComposerPromptEditorTiptap";
import { Dialog, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { usePacCompact } from "../shell/pacPhone";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";

/** Keep Enter for new lines while writing a longer message. */
export function pacEffectiveSendShortcut<T extends string | undefined>(
  sendShortcut: T,
  expanded: boolean,
): T | "mod-enter" {
  return expanded ? "mod-enter" : sendShortcut;
}

export function usePacComposerExpanded(
  draftKey: string,
  editorRef: RefObject<ComposerPromptEditorHandle | null>,
) {
  const [open, setOpen] = useState<{ draftKey: string; editor: Editor } | null>(null);
  // ChatComposer stays mounted when the user switches threads.
  if (open && open.draftKey !== draftKey) setOpen(null);
  const toggle = () => {
    const editor = editorRef.current?.getEditor?.();
    if (!editor || editor.isDestroyed) return;
    setOpen(open ? null : { draftKey, editor });
    // The composer handle's focus() restores a single caret, losing a range selected for formatting.
    if (!editor.isEditable) return;
    editor.view.focus();
    // A long draft can leave the caret outside the shorter scrollport after the resize.
    const dom = editor.view.dom;
    const view = dom.ownerDocument.defaultView;
    view?.requestAnimationFrame(() => {
      const resizing = dom
        .getAnimations()
        .filter(
          (motion) =>
            motion instanceof view.CSSTransition && motion.transitionProperty.endsWith("height"),
        );
      void Promise.allSettled(resizing.map((motion) => motion.finished)).then(() => {
        if (editor.isDestroyed || !editor.isFocused || editor.view.composing) return;
        if (editorRef.current?.getEditor?.() !== editor || dom.scrollHeight <= dom.clientHeight)
          return;
        editor.view.dispatch(editor.state.tr.scrollIntoView());
      });
    });
  };
  return { expanded: open !== null, editor: open?.editor, toggle, collapse: () => setOpen(null) };
}

export function PacComposerExpandButton({
  expanded,
  onToggle,
  phonePage,
}: {
  expanded: boolean;
  onToggle: () => void;
  phonePage?: boolean;
}) {
  const gt = useGT();
  const compact = usePacCompact();
  const label = expanded ? gt`Collapse composer` : gt`Expand composer`;
  const Icon = expanded ? Minimize2Icon : Maximize2Icon;
  if (phonePage && expanded && compact) {
    return (
      <div data-pac-phone-edit-title="">
        <button
          type="button"
          aria-label={label}
          data-pac-composer-expand="true"
          aria-expanded
          onPointerDown={(event) => event.preventDefault()}
          onClick={onToggle}
        >
          <Icon size={20} strokeWidth={1.75} />
        </button>
        <h2>{gt`Edit message`}</h2>
        <button
          type="button"
          aria-label={gt`Done`}
          onPointerDown={(event) => event.preventDefault()}
          onClick={onToggle}
        >
          <CheckIcon size={23} />
        </button>
      </div>
    );
  }
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            data-pac-composer-expand="true"
            aria-label={label}
            aria-expanded={expanded}
            // Keep the caret where it is: the editor must not blur on the way.
            onPointerDown={(event) => event.preventDefault()}
            onClick={onToggle}
          >
            <Icon className="size-3.5" strokeWidth={1.75} aria-hidden />
          </button>
        }
      />
      <TooltipPopup side="top">{label}</TooltipPopup>
    </Tooltip>
  );
}

interface ToolbarAction {
  key: string;
  icon: LucideIcon;
  label: string;
  shortcut?: string;
  isActive?: (state: Editor["state"]) => boolean;
  run: (editor: Editor) => void;
  can: (commands: CanCommands) => boolean;
}

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
const mod = isMac ? "⌘" : "Ctrl+";

function format(editor: Editor) {
  // As with the editor shortcuts, parse visible Markdown delimiters before toggling a style.
  return editor.chain().focus().command(collapseShownMarkdownSource);
}

function formattingState(editor: Editor) {
  let state = editor.state;
  if (editor.isActive(MARKDOWN_SOURCE_MARK)) {
    // Read the same selection without dispatching a change to the actual draft.
    editor
      .can()
      .chain()
      .command(collapseShownMarkdownSource)
      .command((props) => {
        state = props.state;
        return true;
      })
      .run();
  }
  return state;
}

const phoneFormats = new Set(["bold", "italic", "bullet", "code"]);
const phonePageFormats = new Set(["undo", "redo", "h1", "bold", "italic", "task", "code"]);

export function PacComposerFormatToolbar({
  editor,
  phonePage,
}: {
  editor: Editor;
  phonePage?: boolean;
}) {
  const gt = useGT();
  const compact = usePacCompact();
  const [more, setMore] = useState(false);
  const groups: ToolbarAction[][] = [
    [
      {
        key: "undo",
        icon: Undo2Icon,
        label: gt`Undo`,
        shortcut: `${mod}Z`,
        run: (e) => e.chain().focus().undo().run(),
        can: (commands) => commands.undo(),
      },
      {
        key: "redo",
        icon: Redo2Icon,
        label: gt`Redo`,
        shortcut: isMac ? "⌘⇧Z" : "Ctrl+Y",
        run: (e) => e.chain().focus().redo().run(),
        can: (commands) => commands.redo(),
      },
    ],
    [
      {
        key: "paragraph",
        icon: PilcrowIcon,
        label: gt`Body text`,
        isActive: (state) => isActive(state, "paragraph") && !isActive(state, "heading"),
        run: (e) => format(e).setParagraph().run(),
        can: (commands) => commands.setParagraph(),
      },
      ...([1, 2, 3] as const).map((level): ToolbarAction => ({
        key: `h${level}`,
        icon: level === 1 ? Heading1Icon : level === 2 ? Heading2Icon : Heading3Icon,
        label: level === 1 ? gt`Heading 1` : level === 2 ? gt`Heading 2` : gt`Heading 3`,
        shortcut: `${"#".repeat(level)} `,
        isActive: (state) => isActive(state, "heading", { level }),
        run: (e) => format(e).toggleHeading({ level }).run(),
        can: (commands) => commands.toggleHeading({ level }),
      })),
    ],
    [
      {
        key: "bold",
        icon: BoldIcon,
        label: gt`Bold`,
        shortcut: `${mod}B`,
        isActive: (state) => isActive(state, "bold"),
        run: (e) => format(e).toggleBold().run(),
        can: (commands) => commands.toggleBold(),
      },
      {
        key: "italic",
        icon: ItalicIcon,
        label: gt`Italic`,
        shortcut: `${mod}I`,
        isActive: (state) => isActive(state, "italic"),
        run: (e) => format(e).toggleItalic().run(),
        can: (commands) => commands.toggleItalic(),
      },
      {
        key: "strike",
        icon: StrikethroughIcon,
        label: gt`Strikethrough`,
        shortcut: isMac ? "⌘⇧S" : "Ctrl+Shift+S",
        isActive: (state) => isActive(state, "strike"),
        run: (e) => format(e).toggleStrike().run(),
        can: (commands) => commands.toggleStrike(),
      },
      {
        key: "code",
        icon: CodeIcon,
        label: gt`Inline code`,
        shortcut: `${mod}E`,
        isActive: (state) => isActive(state, "code"),
        run: (e) => format(e).toggleCode().run(),
        can: (commands) => commands.toggleCode(),
      },
    ],
    [
      {
        key: "bullet",
        icon: ListIcon,
        label: gt`Bulleted list`,
        shortcut: "* ",
        isActive: (state) => isActive(state, "bulletList"),
        run: (e) => format(e).toggleBulletList().run(),
        can: (commands) => commands.toggleBulletList(),
      },
      {
        key: "ordered",
        icon: ListOrderedIcon,
        label: gt`Numbered list`,
        shortcut: "1. ",
        isActive: (state) => isActive(state, "orderedList"),
        run: (e) => format(e).toggleOrderedList().run(),
        can: (commands) => commands.toggleOrderedList(),
      },
      {
        key: "task",
        icon: ListChecksIcon,
        label: gt`Task list`,
        shortcut: "[ ] ",
        isActive: (state) => isActive(state, "taskList"),
        run: (e) => format(e).toggleTaskList().run(),
        can: (commands) => commands.toggleTaskList(),
      },
    ],
    [
      {
        key: "quote",
        icon: QuoteIcon,
        label: gt`Quote`,
        shortcut: "> ",
        isActive: (state) => isActive(state, "blockquote"),
        run: (e) => format(e).toggleBlockquote().run(),
        can: (commands) => commands.toggleBlockquote(),
      },
      {
        key: "codeBlock",
        icon: SquareCodeIcon,
        label: gt`Code block`,
        shortcut: "```",
        isActive: (state) => isActive(state, "codeBlock"),
        run: (e) => format(e).toggleCodeBlock().run(),
        can: (commands) => commands.toggleCodeBlock(),
      },
      {
        key: "rule",
        icon: MinusIcon,
        label: gt`Divider`,
        shortcut: "---",
        run: (e) => format(e).setHorizontalRule().run(),
        can: (commands) => commands.setHorizontalRule(),
      },
    ],
  ];

  // In plain text mode only history commands are available.
  const visibleGroups = editor.schema.nodes.heading ? groups : groups.slice(0, 1);
  const buttons = useEditorState({
    editor,
    selector: ({ editor: current }) => {
      const state = formattingState(current);
      const commands = current.can();
      return visibleGroups.map((group) =>
        group.map((action) => ({
          enabled: current.isEditable && action.can(commands),
          active: action.isActive?.(state),
        })),
      );
    },
  });

  if (compact) {
    const visible = phonePage ? phonePageFormats : phoneFormats;
    const controls = visibleGroups.flatMap((group, index) =>
      group.map((action, i) => ({ action, ...buttons[index]![i]! })),
    );
    const rich = Boolean(editor.schema.nodes.heading);
    const button = ({ action, enabled, active }: (typeof controls)[number], row = false) => (
      <button
        key={action.key}
        type="button"
        aria-label={action.label}
        aria-pressed={active}
        data-pac-composer-toolbar-button={action.key}
        data-active={active || undefined}
        disabled={!enabled}
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => {
          action.run(editor);
          if (action.key !== "undo" && action.key !== "redo") setMore(false);
        }}
      >
        <action.icon size={19} strokeWidth={1.85} aria-hidden />
        {row && <span>{action.label}</span>}
        {row && active && <CheckIcon aria-hidden size={21} />}
      </button>
    );
    return (
      <div role="toolbar" aria-label={gt`Formatting`} data-pac-composer-toolbar="phone">
        <div data-pac-format-primary="">
          {controls
            .filter(({ action }) => !rich || visible.has(action.key))
            .map((item) => button(item))}
          {rich && (
            <button
              type="button"
              aria-label={gt`More`}
              aria-expanded={more}
              data-pac-composer-toolbar-button="more"
              data-active={more || undefined}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => setMore(!more)}
            >
              <EllipsisIcon size={20} aria-hidden />
            </button>
          )}
        </div>
        {rich && phonePage && (
          <Dialog open={more} onOpenChange={setMore}>
            <DialogPopup data-phone-format-sheet="" showCloseButton={false} finalFocus={false}>
              <header>
                <button
                  type="button"
                  data-pac-phone-circle=""
                  aria-label={gt`Close`}
                  onClick={() => setMore(false)}
                >
                  <XIcon size={21} aria-hidden />
                </button>
                <DialogTitle>{gt`Format`}</DialogTitle>
              </header>
              <div data-pac-format-options="">
                {[
                  ["paragraph", "h1", "h2", "h3"],
                  ["bullet", "ordered", "task", "quote", "codeBlock", "rule", "strike"],
                ].map((keys) => (
                  <div key={keys[0]}>
                    {keys.map((key) => {
                      const item = controls.find(({ action }) => action.key === key);
                      return item ? button(item, true) : null;
                    })}
                  </div>
                ))}
              </div>
            </DialogPopup>
          </Dialog>
        )}
        {rich && more && !phonePage && (
          <div data-pac-format-options="">
            {controls.filter(({ action }) => !visible.has(action.key)).map((item) => button(item))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div role="toolbar" aria-label={gt`Formatting`} data-pac-composer-toolbar="true">
      {visibleGroups.map((group, index) => (
        <div key={group[0]!.key} data-pac-composer-toolbar-group="true">
          {index > 0 ? <span aria-hidden data-pac-composer-toolbar-sep="true" /> : null}
          {group.map((action, actionIndex) => {
            const Icon = action.icon;
            const { enabled, active } = buttons[index]![actionIndex]!;
            return (
              <Tooltip key={action.key}>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label={action.label}
                      aria-pressed={active}
                      disabled={!enabled}
                      data-pac-composer-toolbar-button="true"
                      data-active={active || undefined}
                      // A toolbar click must not take the selection away from the editor.
                      onPointerDown={(event) => event.preventDefault()}
                      onClick={() => action.run(editor)}
                    >
                      <Icon className="size-4" strokeWidth={1.75} aria-hidden />
                    </button>
                  }
                />
                <TooltipPopup side="bottom">
                  {action.label}
                  {action.shortcut ? (
                    <span className="ms-2 font-mono opacity-60">{action.shortcut.trim()}</span>
                  ) : null}
                </TooltipPopup>
              </Tooltip>
            );
          })}
        </div>
      ))}
    </div>
  );
}
