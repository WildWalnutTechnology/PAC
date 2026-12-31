import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { getFirstTextEditor } from "@plait/common";
import { Transforms } from "slate";
import { BasicShapes } from "@plait/draw";
import { isBoardPhone } from "./phoneLayout.js";
import {
  BoardTransforms, getHitElementByPoint, getRectangleByElements, getSelectedElements, getViewportOrigination, isHitSelectedRectangle, isSelectedElement,
  type PlaitOptionsBoard, type WithHandPluginOptions,
  PlaitBoard, PlaitPluginKey, PlaitPointerType, toHostPoint, toViewBoxPoint, updateViewportOffset,
} from "@plait/core";

// Classify the screen before the soft keyboard can resize a tablet workspace.
const coarse = navigator.maxTouchPoints > 0 || matchMedia("(any-pointer: coarse)").matches;
const phoneScreen = isBoardPhone(navigator.userAgent, new URLSearchParams(location.search).get("pac_layout"),
  Math.min(screen.width, screen.height), coarse);
const touch = phoneScreen || coarse;

/** Fit the visible drawing area between the floating phone controls. */
export function fitPhoneBoard(board: PlaitBoard) {
  if (!board.children.length) return;
  const host = PlaitBoard.getBoardContainer(board);
  if (!host?.isConnected || PlaitBoard.hasBeenTextEditing(board)) return;
  const { width, height } = host.getBoundingClientRect();
  if (width < 80 || height < 205) return;
  const area = getRectangleByElements(board, board.children, true);
  const top = 62;
  const bottom = 84;
  const available = height - top - bottom;
  if (available < 64 || !area.width || !area.height) return;
  const zoom = Math.min(1, (width - 32) / area.width, available / area.height);
  BoardTransforms.updateViewport(board, [
    area.x + area.width / 2 - width / (2 * zoom),
    area.y + area.height / 2 - (top + available / 2) / zoom,
  ], zoom);
  // Plait may coalesce a resize with scrolling or a previous fit at the
  // same zoom. Reapply the current offset once the new SVG viewBox is live.
  requestAnimationFrame(() => {
    if (phoneScreen && host.isConnected && board.viewport.zoom === zoom) updateViewportOffset(board);
  });
}

function layout() {
  // The iframe gets the available work area, including on rotation and keyboard resize.
  const landscapePhone = phoneScreen && innerWidth < 960 && innerHeight <= 450;
  const compact = touch && (innerWidth < 768 || landscapePhone);
  return { touch, phone: touch && phoneScreen, compact, compactTools: touch && innerWidth < 470, narrow: compact || innerWidth < 720 };
}

export function useBoardLayout() {
  const [mode, setMode] = useState(layout);
  useEffect(() => {
    const update = () => {
      const next = layout();
      setMode((prev) => prev.compact === next.compact && prev.narrow === next.narrow &&
        prev.compactTools === next.compactTools ? prev : next);
    };
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  return mode;
}

// Keep one-finger canvas navigation available after drawing switches back to selection.
// Long press, dragging a shape and using a stylus still belong to Plait.
export function enableBoardTouch(board: PlaitBoard) {
  if (!touch) return;
  let pan = false;
  let editingTap: PointerEvent | null = null;
  let insertingText = false;
  let finger = false;
  const { pointerDown, pointerUp, pointerCancel, isHit } = board;
  // Empty shapes have a thin outline. A finger can grab their interior too.
  board.isHit = (element, point, strict) =>
    isHit(element, point, finger && board.pointer === PlaitPointerType.selection ? false : strict);
  board.pointerDown = (event) => {
    editingTap = null;
    finger = event.pointerType === "touch" && event.isPrimary;
    pan = false;
    if (finger && !PlaitBoard.hasBeenTextEditing(board)) {
      insertingText = board.pointer === BasicShapes.text;
      if (insertingText) editingTap = event;
      if (board.pointer === PlaitPointerType.selection) {
        const point = toViewBoxPoint(board, toHostPoint(board, event.x, event.y));
        const hit = getHitElementByPoint(board, point);
        pan = !hit && !isHitSelectedRectangle(board, point);
        if (hit && isSelectedElement(board, hit) && getSelectedElements(board).length === 1) editingTap = event;
      }
    }
    pointerDown(event);
  };
  board.pointerCancel = (event) => {
    editingTap = null;
    finger = false;
    pointerCancel(event);
  };
  board.pointerUp = (event) => {
    const start = editingTap;
    editingTap = null;
    pointerUp(event);
    if (finger) queueMicrotask(() => { finger = false; });
    if (!start || start.pointerId !== event.pointerId || Math.hypot(start.x - event.x, start.y - event.y) > 5) return;
    if (PlaitBoard.hasBeenTextEditing(board) || PlaitBoard.isReadonly(board)) return;
    // Plait applies a new text node in a microtask. Stay in this user gesture
    // to let WebKit open the system keyboard on the same tap.
    queueMicrotask(() => editText(board, event, insertingText));
  };
  (board as PlaitOptionsBoard).setPluginOptions<WithHandPluginOptions>(PlaitPluginKey.withHand, {
    isHandMode: (board: PlaitBoard, event: PointerEvent) => {
      if (event.pointerType !== "touch" || !PlaitBoard.isPointer(board, PlaitPointerType.selection)) return false;
      return pan && !PlaitBoard.hasBeenTextEditing(board);
    },
  });
}

function editText(board: PlaitBoard, event: PointerEvent, inserting: boolean) {
  const host = PlaitBoard.getBoardContainer(board);
  if (!host?.isConnected) return;
  flushSync(() => board.dblClick(event));
  const field = host.querySelector<HTMLElement>(editable);
  field?.focus({ preventScroll: true });
  if (!field || !inserting) return;
  const item = getSelectedElements(board)[0];
  const editor = item && getFirstTextEditor(item);
  // Plait puts the mobile caret at the end on the next task. Select the new
  // placeholder so typing replaces it, without ever selecting existing text.
  const initial = editor?.children[0];
  window.setTimeout(() => {
    if (editor && editor.children[0] === initial && document.activeElement === field) {
      Transforms.select(editor, [0]);
    }
  }, 0);
}

const editable = '[data-slate-editor][contenteditable="true"]';

function keepVisible(board: PlaitBoard) {
  const host = PlaitBoard.getBoardContainer(board);
  const area = host?.getBoundingClientRect();
  const origin = getViewportOrigination(board);
  if (!origin || !area?.height || !area.width) return;
  const zoom = board.viewport.zoom;
  const editor = host.querySelector<HTMLElement>(editable);
  let x: number, y: number;
  if (editor) {
    const selection = window.getSelection();
    const caret = selection?.rangeCount && editor.contains(selection.focusNode)
      ? selection.getRangeAt(0).getBoundingClientRect() : null;
    const rect = caret?.height ? caret : editor.getBoundingClientRect();
    x = (rect.left + rect.right) / 2 - area.left;
    y = (rect.top + rect.bottom) / 2 - area.top;
  } else {
    const selected = getSelectedElements(board);
    if (!selected.length) return;
    const rect = getRectangleByElements(board, selected, false);
    x = (rect.x + rect.width / 2 - origin[0]) * zoom;
    y = (rect.y + rect.height / 2 - origin[1]) * zoom;
  }
  const inset = Math.min(80, area.height / 3);
  const dx = x < 20 || x > area.width - 20 ? x - area.width / 2 : 0;
  const dy = y < inset || y > area.height - inset ? y - area.height / 2 : 0;
  if (dx || dy) BoardTransforms.updateViewport(board, [origin[0] + dx / zoom, origin[1] + dy / zoom]);
}

// A standalone browser can shrink just the visual viewport. Inside PAC the host
// resizes the entire iframe, so don't subtract another keyboard or safe-area inset.
export function useBoardViewport(boardRef: React.RefObject<PlaitBoard | null>) {
  useEffect(() => {
    if (!touch) return;
    const viewport = window.visualViewport;
    let frame = 0;
    let width = innerWidth;
    let refit = false;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const board = boardRef.current;
        if (!board) return;
        if (refit) fitPhoneBoard(board);
        refit = false;
        keepVisible(board);
      });
    };
    const resize = () => {
      // Keyboard-only height changes should keep the current caret and zoom.
      if (phoneScreen && Math.abs(innerWidth - width) > 100) refit = true;
      width = innerWidth;
      const height = viewport?.scale === 1 ? Math.min(innerHeight, viewport.height) : innerHeight;
      document.documentElement.style.setProperty("--board-height", `${height}px`);
      schedule();
    };
    const typing = () => {
      if (document.activeElement?.matches(editable)) schedule();
    };
    resize();
    window.addEventListener("resize", resize);
    viewport?.addEventListener("resize", resize);
    document.addEventListener("focusin", typing);
    document.addEventListener("input", typing);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", resize);
      viewport?.removeEventListener("resize", resize);
      document.removeEventListener("focusin", typing);
      document.removeEventListener("input", typing);
      document.documentElement.style.removeProperty("--board-height");
    };
  }, [boardRef]);
}
