import { isPacProduct } from "../product";

const CHARACTER_LIMIT = 1_000;
const LINE_LIMIT = 30;

/** Stop at the first threshold, without splitting a large clipboard into an array. */
export function isLongPacPaste(text: string): boolean {
  if (!isPacProduct()) return false;
  let characters = 0;
  let lines = 1;
  let previousWasCR = false;
  for (const character of text) {
    if (character === "\n" && previousWasCR) {
      previousWasCR = false;
      continue;
    }
    previousWasCR = character === "\r";
    if (previousWasCR || character === "\n") lines++;
    if (++characters >= CHARACTER_LIMIT || lines >= LINE_LIMIT) return true;
  }
  return false;
}
