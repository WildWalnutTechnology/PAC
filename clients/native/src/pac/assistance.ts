// oxlint-disable effecttsgo/global-timers -- revoke an expiring grant even while the renderer is suspended
import { PacAccountError } from "@t3tools/pac-account/client";
import type { PacNetworkNode } from "@t3tools/pac-account/model";
import type { PacDeviceNode } from "@t3tools/pac-bridge";
import {
  type PacAssistanceRequest,
  type PacAssistanceState,
  normalizeAssistanceContact,
} from "@t3tools/pac-contracts";

import {
  assistanceDeviceCode,
  fixedAssistanceAccess,
  type makeAssistanceAccess,
} from "./assistanceAccess.ts";
import {
  assistanceEnded,
  assistanceRequest,
  assistanceSettingsRequest,
  assistanceState,
} from "./assistanceProtocol.ts";

export interface AssistanceWindow {
  readonly frame: object;
  readonly trusted: () => boolean;
  readonly notify: () => void;
  readonly onClose: (close: () => void) => () => void;
}

interface Deps {
  readonly account: () => string | null;
  readonly access?: ReturnType<typeof makeAssistanceAccess>;
  readonly now: () => number;
  readonly handle: () => string;
  readonly local: () => Pick<
    PacDeviceNode,
    "state" | "deviceId" | "cloudControl" | "screenControl"
  >;
  readonly nodes: () => Promise<
    readonly Pick<PacNetworkNode, "deviceId" | "deviceName" | "online" | "headless">[]
  >;
  readonly exchange: (request: PacAssistanceRequest, cancel?: AbortSignal) => Promise<unknown>;
}

interface Session {
  readonly owner: AssistanceWindow;
  readonly account: string;
  readonly deviceId: string | null;
  readonly handle: string;
  readonly cancel: AbortController;
  unlink?: () => void;
  expiry?: ReturnType<typeof setTimeout>;
  expiresAt?: number;
  token?: string;
  email?: string;
  contact?: string;
  revision?: string;
  mode?: PacAssistanceState["mode"];
  files?: PacAssistanceState["files"];
  receivedOffer?: boolean;
  approving?: boolean;
  sentDescription?: boolean;
}

const refused = () => new Error("Assistance unavailable.");

/** The renderer holds a local handle. Only this window's main-process session holds the actual token. */
export function makeAssistance(deps: Deps) {
  let active: Session | null = null;
  let disabling = 0;
  let changing = false;
  let epoch = 0;
  type Pause = "locked" | "suspended" | "sign-out" | "inactive" | "client-lock";
  const paused = new Set<Pause>();
  const canHost = (deviceId: string, mode?: PacAssistanceState["mode"]) => {
    if (disabling) return false;
    const local = deps.local();
    return (
      local.deviceId === deviceId &&
      local.state === "connected" &&
      local.cloudControl.enabled &&
      local.screenControl.supported &&
      local.screenControl.enabled &&
      local.screenControl.screenRecording !== false &&
      (mode !== "control" || local.screenControl.accessibility !== false)
    );
  };
  const authorized = (session: Session, mode = session.mode) => {
    if (paused.size || !session.owner.trusted() || session.account !== deps.account()) return false;
    if (session.expiresAt !== undefined && session.expiresAt <= deps.now()) return false;
    return session.deviceId === null || canHost(session.deviceId, mode);
  };

  const revokeRole = (session: Session) => {
    if (session.token && session.account === deps.account())
      void deps.exchange({ action: "end", token: session.token }).catch(() => {});
  };

  const stop = (notify = true, revoke = true) => {
    const session = active;
    if (!session) return;
    active = null;
    session.cancel.abort();
    clearTimeout(session.expiry);
    session.unlink?.();
    if (notify) session.owner.notify();
    if (revoke) revokeRole(session);
  };

  const reconcile = () => {
    if (active && !authorized(active)) stop();
  };

  const expire = (session: Session, expiresAt: number) => {
    if (session.expiresAt === expiresAt) return;
    clearTimeout(session.expiry);
    session.expiresAt = expiresAt;
    session.expiry = setTimeout(
      () => {
        if (session === active) stop();
      },
      Math.min(2_147_483_647, expiresAt - deps.now()),
    );
  };

  const settings = async (raw: unknown, trusted: () => boolean) => {
    reconcile();
    const input = assistanceSettingsRequest(raw);
    const account = deps.account();
    const started = epoch;
    if (!input || !account || !deps.access || changing) throw refused();
    const writing = input.action !== "read";
    const current = () =>
      started === epoch &&
      !paused.size &&
      trusted() &&
      account === deps.account() &&
      (!writing || !active) &&
      (input.action !== "save" || canHost(input.deviceId));
    if (!current()) throw refused();
    if (writing) changing = true;
    try {
      const result = await deps.access.settings(input, current);
      if (!current()) throw refused();
      return result;
    } finally {
      if (writing) changing = false;
    }
  };

  const favorites = async (raw: unknown, trusted: () => boolean) => {
    const account = deps.account();
    const started = epoch;
    const current = () =>
      started === epoch && !paused.size && trusted() && account === deps.account();
    if (!account || !deps.access || !current()) throw refused();
    const book = await deps.access.favorites(raw, current);
    if (!current()) throw refused();
    return book;
  };

  const request = async (raw: unknown, owner: AssistanceWindow): Promise<PacAssistanceState> => {
    reconcile();
    const input = assistanceRequest(raw, active?.mode);
    const account = deps.account();
    if (!input || !owner.trusted() || !account || paused.size) throw refused();
    const opening = input.action === "create" || input.action === "join";
    let session: Session;
    if (opening) {
      if (active || changing) throw refused();
      session = {
        owner,
        account,
        deviceId: input.action === "create" ? input.deviceId : null,
        handle: deps.handle(),
        cancel: new AbortController(),
      };
      if (!authorized(session)) throw refused();
      active = session;
      // A saved setting never creates an unattended listener. Bound the invitation
      // locally even if a delayed or invalid response advertises a later expiry.
      if (input.access) expire(session, deps.now() + 5 * 60_000);
      session.unlink = owner.onClose(() => {
        if (active === session) stop();
      });
    } else {
      if (
        !active ||
        active.owner.frame !== owner.frame ||
        active.handle !== input.token ||
        !active.token
      )
        throw refused();
      session = active;
      if (input.action === "end") {
        stop(false);
        return assistanceEnded;
      }
      if (input.action === "approve") {
        if (
          !session.deviceId ||
          !session.email ||
          session.mode ||
          session.approving ||
          !authorized(session, input.mode)
        )
          throw refused();
        session.approving = true;
      }
      if (input.action === "offer" || input.action === "answer") {
        const permitted =
          input.action === "offer"
            ? session.deviceId && session.mode
            : !session.deviceId && session.receivedOffer;
        if (!permitted || session.sentDescription) throw refused();
        session.sentDescription = true;
      }
    }
    try {
      let outbound: PacAssistanceRequest;
      const current = () => active === session && authorized(session);
      if (input.action === "create") {
        const matches = (await deps.nodes()).filter((node) => node.deviceId === input.deviceId);
        const node = matches[0];
        if (matches.length !== 1 || !node?.online || node.headless !== false || !node.deviceName)
          throw refused();
        const { action, deviceId } = input;
        if (input.access) {
          if (!deps.access) throw refused();
          const { revision } = input.access;
          const access = await deps.access.forHost(deviceId, revision, current);
          session.revision = revision;
          if (access.type === "contact") session.contact = access.email;
          outbound = { action, deviceId, access };
        } else outbound = { action, deviceId };
      } else if (input.action === "join") {
        const { action, code, access } = input;
        if (!access) outbound = { action, code };
        else if (access.type === "contact")
          outbound = { action, code, access: { type: "contact" } };
        else
          outbound = { action, code, access: await fixedAssistanceAccess(code, access.passcode) };
      } else {
        if (input.action === "approve" && session.revision) {
          if (!session.deviceId || !deps.access) throw refused();
          await deps.access.forHost(session.deviceId, session.revision, current);
          if (!authorized(session, input.mode)) throw refused();
        }
        outbound = { ...input, token: session.token! };
      }
      if (!current()) throw refused();
      const body = await deps.exchange(outbound, session.cancel.signal);
      const state = assistanceState(body, outbound, session.deviceId !== null);
      if (state?.token) {
        session.token = state.token;
        // The server may have accepted an invitation just as this window closed.
        // Revoke that late response without ever exposing it to another login.
        if (session !== active) revokeRole(session);
      }
      if (!current()) throw refused();
      if (state?.phase === "ended") {
        stop(false, false);
        return assistanceEnded;
      }
      // The host pins its own decision. The guest pins the first approval it receives.
      const expected = input.action === "approve" ? input : session;
      if (expected.mode && (state?.mode !== expected.mode || state.files !== expected.files)) {
        stop();
        throw refused();
      }
      if (!state) throw refused();
      if (
        input.action === "approve" &&
        (state.phase !== "approved" || !authorized(session, input.mode))
      )
        throw refused();
      if (
        input.action === "create" &&
        input.access &&
        state.code !== assistanceDeviceCode(input.deviceId)
      )
        throw refused();
      if (state.expiresAt <= deps.now()) throw refused();
      if (
        session.contact &&
        state.guestEmail &&
        normalizeAssistanceContact(state.guestEmail) !== session.contact
      )
        throw refused();
      if (session.email && state.guestEmail && session.email !== state.guestEmail) throw refused();
      if (state.guestEmail) session.email = state.guestEmail;
      if (state.mode && !session.mode) {
        if (
          state.phase !== "approved" ||
          (session.deviceId ? input.action !== "approve" : input.action !== "poll")
        )
          throw refused();
        session.mode = state.mode;
        session.files = state.files;
      }
      if (!session.deviceId && state.sdp) session.receivedOffer = true;
      const expiresAt =
        !session.mode && session.expiresAt !== undefined
          ? Math.min(session.expiresAt, state.expiresAt)
          : state.expiresAt;
      expire(session, expiresAt);
      return { ...state, expiresAt, ...(opening ? { token: session.handle } : {}) };
    } catch (cause) {
      if (session === active) {
        const signedOut = cause instanceof PacAccountError && cause.failure === "signed-out";
        stop(signedOut || !authorized(session), !signedOut);
        if (signedOut && account === deps.account())
          throw new PacAccountError("signed-out", "Sign in to PAC first.", 401);
      }
      throw refused();
    }
  };

  return {
    request,
    settings,
    favorites,
    reconcile,
    stop: () => {
      epoch++;
      stop();
    },
    // A permission write may wait for native status. Don't start another host on that stale view.
    async setPermission(enabled: boolean, write: () => Promise<void>) {
      if (enabled) return write();
      epoch++;
      disabling++;
      try {
        reconcile();
        await write();
      } finally {
        disabling--;
      }
    },
    pause(reason: Pause, enabled: boolean) {
      if (enabled) {
        epoch++;
        paused.add(reason);
        stop();
      } else paused.delete(reason);
    },
  };
}
