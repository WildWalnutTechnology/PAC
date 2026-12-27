import { useState, type ReactElement } from "react";

type Batch = { readonly start: number; readonly end: number };

/** A reconnect can deliver hundreds of completed blocks in a single render.
 * Build each such run off the live WebKit tree. Never move the previous
 * tail (which may contain a selection), or wrap the new live tail. */
export function PhoneMarkdownBlocks({ blocks }: { blocks: readonly ReactElement[] }) {
  const [previous, setPrevious] = useState<{ length: number; groups: readonly Batch[] }>(() => ({
    length: blocks.length,
    groups: [],
  }));
  let { groups } = previous;
  if (previous.length !== blocks.length) {
    const end = blocks.length - 2;
    if (previous.length > blocks.length) {
      groups = groups.filter((group) => group.end <= end);
    } else if (end - previous.length >= 8) {
      groups = [...groups, { start: previous.length, end }];
    }
    setPrevious({ length: blocks.length, groups });
    // React retries this render immediately with the updated boundaries.
    return blocks;
  }
  if (!groups.length) return blocks;
  const result: ReactElement[] = [];
  let index = 0;
  for (const group of groups) {
    for (; index < group.start; index++) result.push(blocks[index]!);
    result.push(
      <div key={"batch-" + group.start} className="contents" data-pac-markdown-batch="">
        {blocks.slice(group.start, group.end)}
      </div>,
    );
    index = group.end;
  }
  for (; index < blocks.length; index++) result.push(blocks[index]!);
  return result;
}
