import { useCallback, useEffect, useRef, useState } from "react";
import type { DesktopNotchState } from "@t3tools/pac-bridge";

export interface DropTarget {
  target: "cloud" | "bot" | "device";
  targetId: string;
  name: string;
  avatar?: string;
}

export function useDropQueue(live: DesktopNotchState["live"]) {
  const queue = useRef<Array<{ file: File; id: string; to: DropTarget; scope: string }>>([]);
  const sequence = useRef(0);
  const [error, fail] = useState(false);
  const timer = useRef<number>(undefined);
  const { id, status, received } = live?.transfer ?? {};
  const abort = useCallback(() => {
    queue.current = [];
    fail(true);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => fail(false), 3500);
  }, []);
  const read = useCallback(
    (offset: number) => {
      const head = queue.current[0];
      if (!head) return;
      clearTimeout(timer.current);
      timer.current = window.setTimeout(abort, 45000);
      const { file, id, to, scope } = head;
      void file
        .slice(offset, offset + 2097152)
        .arrayBuffer()
        .then((buffer) => {
          if (queue.current[0] === head)
            window.notch.act({
              type: "file",
              scope,
              id,
              target: to.target,
              targetId: to.targetId,
              name: file.name,
              size: file.size,
              offset,
              bytes: new Uint8Array(buffer),
            });
        })
        .catch(abort);
    },
    [abort],
  );
  useEffect(() => {
    if (!id || id !== queue.current[0]?.id) return;
    clearTimeout(timer.current);
    if (status === "reading") read(received ?? 0);
    if (status === "failed") queue.current = [];
    if (status === "done") {
      queue.current.shift();
      read(0);
    }
  }, [id, status, received, read]);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      queue.current = [];
    },
    [],
  );
  return {
    error,
    drop: (files: File[], to: DropTarget) => {
      if (!live || !files.length) return;
      const busy = queue.current.length > 0;
      fail(false);
      for (const file of files)
        queue.current.push({
          file,
          id: String(performance.timeOrigin) + "-" + performance.now() + "-" + sequence.current++,
          to,
          scope: live.scope,
        });
      if (!busy) read(0);
    },
  };
}
