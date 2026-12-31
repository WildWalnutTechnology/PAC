import type { PacComputer } from "@t3tools/pac-account/model";

/** What this App holds locally about a computer's privacy choice (connectionGuard.ts). */
export interface ComputerPolicyState {
  /** The user agreed on this device that the computer may be reached directly. */
  readonly accepted: boolean;
  /** A switch to the privacy gateway still waits for the computer's confirmation. */
  readonly blocked: boolean;
  /** This App is changing the computer's connection mode right now. */
  readonly transitioning: boolean;
}

type PolicyFields = Pick<PacComputer, "connectionMode" | "connectionState">;

/** Whether this App may reach the cloud computer itself over the account network. */
export const allowsDirectConnection = (computer: PolicyFields, state: ComputerPolicyState) =>
  computer.connectionMode === "direct" &&
  computer.connectionState === "ready" &&
  state.accepted &&
  !state.blocked &&
  !state.transitioning;

/**
 * Whether this App may open a remote screen straight to a device for the cloud computer.
 * The screen runs from this App to the device over the account network and the computer only
 * signs the ticket: behind the privacy gateway it learns neither address (screen-protocol-v2.md
 * section 6). So a confirmed gateway policy allows it too; a privacy switch in progress does not.
 */
export const allowsDirectScreen = (computer: PolicyFields, state: ComputerPolicyState) =>
  allowsDirectConnection(computer, state) ||
  (computer.connectionMode === "gateway" &&
    computer.connectionState === "ready" &&
    !state.blocked &&
    !state.transitioning);
