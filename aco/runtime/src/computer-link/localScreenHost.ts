// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- One bounded, local Unix socket per PAC App screen operation.
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";

import { PacHttpError } from "../util.ts";
import { encodeRecord, screenReplyReader } from "./screenProtocol.ts";
import type { LinkCommandResult } from "./service.ts";

// The private PAC App socket protocol in pac-node/cmd/pac-node/screen_host.go.
// The host still starts a fresh, permission-checked helper for every request.
const STDIN = 0x69;
const EOF = 0x63;
const unavailable = () =>
  new PacHttpError(503, "pac_app_not_running", "请先打开这台 Mac 上的 PAC App。");

export function runLocalScreenHost(
  path: string,
  args: readonly string[],
  options: { input?: string; timeoutMs: number; maxOutput?: number; binaryStdout?: boolean },
  assertCurrent: () => void,
): Promise<LinkCommandResult> {
  return new Promise((resolve, reject) => {
    const stat = NodeFS.lstatSync(path, { throwIfNoEntry: false });
    if (!stat?.isSocket() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0)
      throw unavailable();
    const header = JSON.stringify({
      args,
      env: { PAC_NODE_PEER: "Local Agent", PAC_NODE_SESSION: "local" },
    });
    const input = Buffer.from(options.input ?? "");
    if (Buffer.byteLength(header) >= 65_536 || input.length > 1 << 20)
      throw new PacHttpError(400, "invalid_argument", "本次输入过长。");
    const readReply = screenReplyReader(options);
    let sent = false;
    let ended = false;
    const socket = NodeNet.createConnection(path);
    // Do not retry on loss of the receipt. Input may already have reached the desktop.
    const fail = () => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      socket.destroy();
      reject(
        sent
          ? new PacHttpError(502, "device_unreachable", "PAC App 的屏幕连接已中断。")
          : unavailable(),
      );
    };
    const timer = setTimeout(fail, options.timeoutMs);
    socket.once("error", fail);
    socket.once("close", fail);
    socket.once("connect", () => {
      if (ended) return;
      try {
        assertCurrent();
        sent = true;
        socket.write(
          Buffer.concat([
            Buffer.from(header + "\n"),
            ...(input.length ? [encodeRecord(STDIN, input)] : []),
            encodeRecord(EOF, Buffer.alloc(0)),
          ]),
        );
      } catch (error) {
        ended = true;
        clearTimeout(timer);
        socket.destroy();
        reject(error);
      }
    });
    socket.on("data", (chunk: Buffer) => {
      if (ended) return;
      try {
        const result = readReply(chunk);
        if (!result) return;
        ended = true;
        clearTimeout(timer);
        socket.destroy();
        resolve(result);
      } catch {
        fail();
      }
    });
  });
}
