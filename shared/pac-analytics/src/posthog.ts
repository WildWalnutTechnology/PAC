import { PostHogCoreStateless, type PostHogFetchOptions } from "@posthog/core";

// The stateless SDK has no DOM capture, cookies, remote configuration or replay.
// Immediate delivery avoids a persistent queue that could outlive consent.
export class PacPostHog extends PostHogCoreStateless {
  constructor(token: string) {
    super(token, {
      host: "https://us.i.posthog.com",
      disableGeoip: true,
      disableCompression: true,
      fetchRetryCount: 0,
      requestTimeout: 5_000,
    });
  }

  getLibraryId() {
    return "pac-posthog-core";
  }
  getLibraryVersion() {
    return "1.74.1";
  }
  getCustomUserAgent() {}
  getPersistedProperty() {
    return undefined;
  }
  setPersistedProperty() {}

  fetch(url: string, options: PostHogFetchOptions) {
    // oxlint-disable-next-line effecttsgo/global-fetch -- the browser SDK requires a native fetch adapter with keepalive across redirects.
    return globalThis.fetch(url, {
      ...options,
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "error",
      keepalive: true,
    });
  }

  capture(id: string, name: string, properties: Record<string, string | number>, timestamp: Date) {
    return this.captureStatelessImmediate(
      id,
      name,
      { ...properties, $process_person_profile: false },
      { timestamp },
    );
  }
}
