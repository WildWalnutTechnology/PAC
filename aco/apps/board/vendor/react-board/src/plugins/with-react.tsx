import { type PlaitTextBoard, type RenderComponentRef, type TextProps } from '@plait/common';
import type { PlaitBoard } from '@plait/core';
import { createRoot } from 'react-dom/client';
import { Text } from '@plait-board/react-text';
import { ReactEditor } from 'slate-react';
import type { ReactBoard } from './board';

export const withReact = (board: PlaitBoard & PlaitTextBoard) => {
  const newBoard = board as PlaitBoard & PlaitTextBoard & ReactBoard;

  newBoard.renderText = (container: Element | DocumentFragment, props: TextProps) => {
    const root = createRoot(container);
    let currentEditor: ReactEditor;
    // A touch can insert and edit a node before React commits the first render.
    // Keep the editor registration in every update so the initial render can coalesce.
    let newProps: TextProps = {
      ...props,
      afterInit: (editor) => {
        currentEditor = editor as ReactEditor;
        props.afterInit?.(editor);
      },
    };
    root.render(<Text {...newProps} />);
    const ref: RenderComponentRef<TextProps> = {
      destroy: () => {
        setTimeout(() => {
          root.unmount();
        }, 0);
      },
      update: (updatedProps: Partial<TextProps>) => {
        const hasUpdated =
          updatedProps &&
          newProps &&
          !Object.keys(updatedProps).every(
            (key) => updatedProps[key as keyof TextProps] === newProps[key as keyof TextProps]
          );
        if (!hasUpdated) {
          return;
        }
        const readonly = currentEditor ? ReactEditor.isReadOnly(currentEditor) : true;
        newProps = { ...newProps, ...updatedProps };
        root.render(<Text {...newProps}></Text>);

        if (readonly === true && newProps.readonly === false) {
          setTimeout(() => {
            if (currentEditor && container.isConnected && !newProps.readonly &&
                !ReactEditor.isFocused(currentEditor)) ReactEditor.focus(currentEditor);
          }, 100);
        } else if (readonly === false && newProps.readonly === true) {
          ReactEditor.blur(currentEditor);
          ReactEditor.deselect(currentEditor);
        }
      },
    };
    return ref;
  };

  return newBoard;
};
