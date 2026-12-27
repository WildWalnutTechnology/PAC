/**
 * 07 · 7.6 desktop-level input lease. 接管 is immediate and bumps the generation (queued agent input of
 * the old one is dropped; a running action finishes and releases keys). Agents act only while nobody
 * controls. The controller's event stream is their presence; a late close never revokes a newer one.
 */
import type { ComputerControlState } from "@t3tools/pac-contracts";

import { PacHttpError } from "../util.ts";

export class ControlChangedError extends PacHttpError {
  constructor(
    code: "control_changed" | "human_control",
    message: string,
    completedActions?: number,
  ) {
    super(409, code, message, {
      nextAction: code === "human_control" ? "wait_for_user" : "observe",
      ...(completedActions !== undefined ? { completedActions } : {}),
    });
  }
}

export const HUMAN_CONTROL_MESSAGE =
  "用户正在控制 Agent 电脑，你的操作被拒绝。等用户归还控制权后，先重新截图再继续。";
export const CONTROL_CHANGED_MESSAGE = "控制权已变更。请重新截图，核对已执行的步骤后再继续。";

interface Holder {
  viewerId: string;
  connectionId?: string | undefined;
  label?: string | undefined;
}

type ControlListener = (state: ComputerControlState, only?: string) => void;

export class DesktopControl {
  private holder: Holder | null = null;
  private epoch = 0;
  private waiting: Holder[] = [];
  private readonly connections = new Map<
    string,
    { viewerId: string; sessionId: string | undefined }
  >();
  private tail: Promise<unknown> | undefined;
  private readonly listeners = new Set<ControlListener>();

  get generation() {
    return this.epoch;
  }

  get controller(): string | null {
    return this.holder?.viewerId ?? null;
  }

  /** The event-stream connection the controller took control from, if any. */
  holderConnection(): string | undefined {
    return this.holder?.connectionId;
  }

  assertConnection(viewerId: string, connectionId: string, sessionId?: string) {
    const connection = this.connections.get(connectionId);
    if (connection?.viewerId !== viewerId || connection.sessionId !== sessionId) {
      throw new ControlChangedError("control_changed", "观看连接已变更，请重新连接后再接管。");
    }
  }

  holdsConnection(viewerId: string, connectionId: string) {
    return (
      this.connections.get(connectionId)?.viewerId === viewerId &&
      this.holder?.viewerId === viewerId &&
      this.holder.connectionId === connectionId
    );
  }

  canControl(viewerId: string, connectionId: string, generation = this.epoch) {
    return !this.tail && generation === this.epoch && this.holdsConnection(viewerId, connectionId);
  }

  state(): ComputerControlState {
    return {
      controller: this.holder?.viewerId ?? null,
      ...(this.holder?.label ? { controllerLabel: this.holder.label } : {}),
      generation: this.epoch,
      waiting: this.waiting.map((entry) => entry.viewerId),
      viewers: new Set(Array.from(this.connections.values(), (connection) => connection.viewerId))
        .size,
    };
  }

  subscribe(listener: ControlListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(only?: string) {
    const state = this.state();
    for (const listener of this.listeners) {
      try {
        listener(state, only);
      } catch {
        // a broken listener must not block hand-over
      }
    }
  }

  private setHolder(next: Holder | null) {
    this.holder = next;
    this.epoch += 1;
    if (next) this.waiting = this.waiting.filter((entry) => entry.viewerId !== next.viewerId);
    this.emit();
  }

  /** A paused task can be resumed without a viewer holding the physical screen. */
  invalidateView() {
    if (!this.holder) this.setHolder(null);
  }

  connect(viewerId: string, connectionId: string, sessionId?: string) {
    this.connections.set(connectionId, { viewerId, sessionId });
    this.emit();
  }

  private hasViewer(viewerId: string) {
    for (const connection of this.connections.values()) {
      if (connection.viewerId === viewerId) return true;
    }
    return false;
  }

  disconnect(connectionId: string) {
    const viewerId = this.connections.get(connectionId)?.viewerId;
    if (viewerId === undefined) return;
    this.connections.delete(connectionId);
    const stillHere = this.hasViewer(viewerId);
    this.waiting = this.waiting.filter(
      (entry) => entry.viewerId !== viewerId || (stillHere && entry.connectionId !== connectionId),
    );
    // Only the connection that took control can drop it; a stale close of an older one cannot.
    if (this.holder && this.holder.connectionId === connectionId) {
      this.handToNext();
      return;
    }
    // A holder from an old client that never sent a connectionId drops when its viewer is gone.
    if (
      this.holder &&
      this.holder.connectionId === undefined &&
      this.holder.viewerId === viewerId &&
      !stillHere
    ) {
      this.handToNext();
      return;
    }
    this.emit();
  }

  private handToNext() {
    while (this.waiting.length > 0) {
      const next = this.waiting.shift()!;
      const connected = next.connectionId
        ? this.connections.get(next.connectionId)?.viewerId === next.viewerId
        : this.hasViewer(next.viewerId);
      if (connected) {
        this.setHolder(next);
        return;
      }
    }
    this.setHolder(null);
  }

  /** 接管控制: immediate. The running agent action finishes first; queued ones are dropped. */
  async take(
    viewerId: string,
    options: { connectionId?: string; label?: string } = {},
  ): Promise<ComputerControlState> {
    // A waiting viewer that takes over leaves the queue: it must not hand control back to itself.
    const before = this.waiting.length;
    this.waiting = this.waiting.filter((entry) => entry.viewerId !== viewerId);
    if (this.holder?.viewerId !== viewerId || this.holder.connectionId !== options.connectionId) {
      this.setHolder({ viewerId, connectionId: options.connectionId, label: options.label });
    } else if (this.waiting.length !== before) {
      this.emit();
    }
    await this.tail;
    return this.state();
  }

  /** Wait for control: immediate when nobody else holds it, otherwise queued. */
  async request(
    viewerId: string,
    options: { connectionId?: string; label?: string } = {},
  ): Promise<ComputerControlState> {
    if (this.holder === null || this.holder.viewerId === viewerId)
      return this.take(viewerId, options);
    if (!this.waiting.some((entry) => entry.viewerId === viewerId)) {
      this.waiting.push({ viewerId, connectionId: options.connectionId, label: options.label });
      this.emit();
    }
    return this.state();
  }

  /** 归还控制权: to the next waiting viewer, or to the agent. */
  release(viewerId: string, connectionId?: string): ComputerControlState {
    if (connectionId !== undefined && !this.holdsConnection(viewerId, connectionId))
      throw new ControlChangedError("control_changed", CONTROL_CHANGED_MESSAGE);
    if (this.holder?.viewerId === viewerId) this.handToNext();
    else {
      const before = this.waiting.length;
      this.waiting = this.waiting.filter((entry) => entry.viewerId !== viewerId);
      if (before !== this.waiting.length) this.emit();
    }
    return this.state();
  }

  /**
   * Runs one agent action under the lease. Fails at once while a person holds
   * control; an action queued before a hand-over is dropped when its turn
   * comes. `isCurrent()` lets a multi-step action stop between steps.
   */
  agent<A>(
    run: (lease: { generation: number; isCurrent(): boolean }) => Promise<A>,
    interrupt = false,
  ): Promise<A> {
    if (this.holder !== null)
      return Promise.reject(new ControlChangedError("human_control", HUMAN_CONTROL_MESSAGE));
    const generation = this.epoch;
    const lease = {
      generation,
      isCurrent: () => this.epoch === generation && this.holder === null,
    };
    const execute = () => {
      if (!lease.isCurrent())
        throw new ControlChangedError("control_changed", CONTROL_CHANGED_MESSAGE);
      return run(lease);
    };
    // Answering a browser dialog or closing its tab can unblock the current action.
    // Both operations must drain before a viewer takes over.
    const previous = this.tail ?? Promise.resolve();
    const result = (interrupt ? Promise.resolve() : previous).then(execute);
    const tail = interrupt ? Promise.allSettled([previous, result]) : result.catch(() => undefined);
    this.tail = tail;
    void tail.then(() => {
      if (this.tail !== tail) return;
      this.tail = undefined;
      // The first taker may have disconnected while the old action was releasing keys.
      // Only the current holder needs another event when its input becomes usable.
      if (this.holder?.connectionId) this.emit(this.holder.connectionId);
    });
    return result;
  }
}
