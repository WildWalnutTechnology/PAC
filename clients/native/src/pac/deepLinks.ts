/**
 * The App's own links (`pac://app/account/callback?code=…`). The OS can deliver one before
 * the account service exists, so links wait here until a handler is set.
 */
import { readSignInCallback } from "@t3tools/pac-account/pkce";
import { isPacRemoteWindowAction, type PacRemoteWindowAction } from "@t3tools/pac-contracts";

import { pacUrlScheme } from "./product.ts";

type SignInHandler = (code: string) => void;

let handler: SignInHandler | null = null;
type TerminalRequest = { readonly computerId: string; readonly mode: "normal" | "rescue" };
let terminalHandler: ((request: TerminalRequest) => void) | null = null;
let pendingTerminal: TerminalRequest | null = null;

export interface PacRemoteRequest {
  readonly computerId: string;
  readonly deviceId: string;
  readonly action: PacRemoteWindowAction;
}

let remoteHandler: ((request: PacRemoteRequest) => void) | null = null;
let pendingRemote: PacRemoteRequest | null = null;

export function setPacRemoteHandler(next: (request: PacRemoteRequest) => void): void {
  remoteHandler = next;
  if (pendingRemote !== null) next(pendingRemote);
  pendingRemote = null;
}

export function setPacTerminalHandler(next: (request: TerminalRequest) => void): void {
  terminalHandler = next;
  if (pendingTerminal !== null) next(pendingTerminal);
  pendingTerminal = null;
}

let computerHandler: ((id: string) => void) | null = null;
let pendingComputer: string | null = null;

export function setPacComputerHandler(next: (id: string) => void): void {
  computerHandler = next;
  if (pendingComputer !== null) next(pendingComputer);
  pendingComputer = null;
}

const pendingCodes: Array<string> = [];

const readCode = (link: string): string | null =>
  readSignInCallback(link, pacUrlScheme(false)) ?? readSignInCallback(link, pacUrlScheme(true));

/** OS links carry identifiers only. Names, SSH aliases and environments come from the account. */
export function receivePacLink(link: string | undefined): boolean {
  if (link === undefined) return false;
  const computer = /^pac(?:-dev)?:\/\/app\/computers\/(server-[a-zA-Z0-9-]{1,100})$/u.exec(link);
  if (computer) {
    if (computerHandler) computerHandler(computer[1]!);
    else pendingComputer = computer[1]!;
    return true;
  }
  const remote =
    /^pac(?:-dev)?:\/\/app\/computers\/(server-[a-zA-Z0-9-]{1,100})\/devices\/(tnd_[a-f0-9]{24})\/(control|view|files|terminal)$/u.exec(
      link,
    );
  if (remote && isPacRemoteWindowAction(remote[3])) {
    const request = { computerId: remote[1]!, deviceId: remote[2]!, action: remote[3] };
    if (remoteHandler) remoteHandler(request);
    else pendingRemote = request;
    return true;
  }
  const terminal =
    /^pac(?:-dev)?:\/\/app\/computers\/(server-[a-zA-Z0-9-]{1,100})\/terminal\/(normal|rescue)$/u.exec(
      link,
    );
  if (terminal) {
    const request: TerminalRequest = {
      computerId: terminal[1]!,
      mode: terminal[2] === "rescue" ? "rescue" : "normal",
    };
    if (terminalHandler) terminalHandler(request);
    else pendingTerminal = request;
    return true;
  }
  const code = readCode(link);
  if (code === null) return false;
  if (handler === null) pendingCodes.push(code);
  else handler(code);
  return true;
}

export function setPacSignInHandler(next: SignInHandler): void {
  handler = next;
  for (const code of pendingCodes.splice(0)) next(code);
}
