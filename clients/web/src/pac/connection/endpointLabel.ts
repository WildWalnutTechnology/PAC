import type { AdvertisedEndpoint } from "@t3tools/contracts";
import { msg } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";

// Keep endpoint.label untouched: it can be user-supplied, and some versions
// include it in the saved preference key. Only translate known desktop defaults.
export function endpointLabel(endpoint: AdvertisedEndpoint, m: MessageResolver) {
  const { id, label, provider, source } = endpoint;
  if (source === "desktop-core" && provider.id === "desktop-core") {
    if (id.startsWith("desktop-loopback:") && label === "This machine")
      return m(msg("This machine"));
    if (id.startsWith("desktop-lan:") && label === "Local network") return m(msg("Local network"));
  }
  if (source === "user" && provider.id === "manual" && id.startsWith("manual:")) {
    if (label === "Custom HTTPS") return m(msg("Custom HTTPS"));
    if (label === "Custom endpoint") return m(msg("Custom endpoint"));
  }
  return label;
}
