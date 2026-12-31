import type { EnvironmentId, ProviderInstanceId, ServerProvider } from "@t3tools/contracts";
import { createContext } from "react";

// A page may still be mounted after the router has announced its successor.
export const PacSettingsPath = createContext<string | null>(null);

/** Searches for a whole page or tab don't have a more specific row to focus. */
export const SETTINGS_PAGE_TARGET = "settings-page";

/** Shared controls inherit PAC sizing in settings, including portalled dialogs. */
export const PacSettingsControls = createContext(false);

/** Only the iOS phone App stack. Computer settings can share the same panels. */
export const IPhoneAppSettings = createContext(false);

// Drafts live only as long as Settings stays open, including while a computer reconnects.
export const ModelDrafts = createContext<Map<string, string> | null>(null);

export const PacModelTarget = createContext<{
  readonly environmentId: EnvironmentId;
  readonly provider: ServerProvider;
  readonly name: string;
  readonly canSave: () => boolean;
  readonly addRequested?: boolean;
  readonly describeModel?: (slug: string) => string;
} | null>(null);

/** Keep confirmations and the header on the same PAC computer name, even when the host reports another name. */
export const AgentComputer = createContext<{
  readonly id: EnvironmentId;
  readonly label: string;
  readonly onRemoved?: (id: ProviderInstanceId) => void;
} | null>(null);

/** The focused view requested by PAC. Other settings hosts keep the full provider panel. */
export const PacProviderView = createContext<
  "models" | "manage" | "usage" | "defaults" | "updates" | null
>(null);
