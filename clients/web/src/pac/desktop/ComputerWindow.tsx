import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import type { ReactNode } from "react";
import type { PacApi } from "../api";
import { WindowCover } from "./AppWindow";

/** A stale saved window can survive an upgrade from a desktop with screen sharing. */
export function ComputerWindow(props: ComputerWindowProps) {
  const gt = useGT();
  return props.visible ? (
    <WindowCover title={gt`Remote desktop is unavailable on this server.`} />
  ) : null;
}

interface ComputerWindowProps {
  readonly onConnected?: (() => void) | undefined;
  /** Whether this window holds input on the desktop. */
  readonly onHoldingControl?: ((holding: boolean) => void) | undefined;
  readonly api: PacApi | null;
  readonly environmentId: EnvironmentId | null;
  readonly visible: boolean;
  /** Which Agent 电脑 desktop to connect to ("default" when omitted, or "bot:<botId>"). */
  readonly desktopId?: string | undefined;
  /** Optional custom heading (e.g. a bot's name) instead of the generic "Agent computer". */
  readonly title?: string | undefined;
  readonly titlePicker?: ReactNode;
  /** Open the personal desktop's Chrome with input enabled. */
  readonly browserMode?: boolean;
  readonly takeOverOnOpen?: boolean;
  readonly siteOrigin?: string;
  /** In a side sheet: only the picture, no task or activity column. */
  readonly compact?: boolean;
  /** Draw the screen inside a monitor. While watching, a click on the picture takes control. */
  readonly device?: boolean;
  readonly previewOnly?: boolean;
  readonly observeOnly?: boolean;
  /** Optional action to pop the side-drawer desktop out into the Desktop page. */
  readonly onExpand?: (() => void) | undefined;
  /** Optional close button for side-drawer usage. */
  readonly onClose?: (() => void) | undefined;
}
