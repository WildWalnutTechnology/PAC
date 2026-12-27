import { desktopActions, desktopAppKind, desktopInteractions, desktopSections } from "./desktop.ts";

// Public, write-only browser project token. Never use a personal or OAuth key here.
export const PAC_PROJECT_TOKEN = "phc_nVoNcCNzBCZDDRf4MjkiL25BZG6Wgsr9wGnHDwr3E8Ao";

const pages = [
  "home",
  "download",
  "pricing",
  "login",
  "profile",
  "invoices",
  "router",
  "usage",
  "billing",
  "orders",
  "configure",
  "review",
  "payment",
  "computers",
  "computer",
  "docs",
  "support",
  "feedback",
  "privacy",
  "terms",
  "about",
  "devices",
  "collaboration",
  "workspace",
  "desktop",
  "files",
  "bots",
  "assistants",
  "create",
  "memory",
  "space",
  "settings",
  "app",
  "remote",
  "onboarding",
  "tasks",
] as const;

// Only deliberate submissions. Derive both names from this list, never from route or form data.
const commonInteractions = [
  "bot_create",
  "bot_memory_save",
  "bot_memory_tidy",
  "bot_memory_delete",
  "space_member_add",
  "space_member_remove",
  "space_supervisor_set",
  "space_supervisor_decision",
  "space_assign",
  "space_unassign",
  "space_board_query",
  "space_issue_create",
  "space_issue_update",
  "file_download",
  "file_share_create",
  "file_share_revoke",
  "file_send_to_bot",
  "folder_create",
  "memory_save",
  "memory_remove",
  "memory_reflect",
  "instructions_save",
  "skill_install",
  "mcp_server_add",
  "cli_tool_install",
  "automation_create",
  "automation_edit",
  "automation_toggle",
  "automation_run_request",
  "automation_delete",
] as const;
const appInteractions = [...commonInteractions, ...desktopInteractions] as const;
export type AppInteraction = (typeof appInteractions)[number];

const actions = [
  ...desktopActions,
  ...appInteractions.map((name) => `${name}_started` as const),
  "google_login_started",
  "web_desktop_clicked",
  "download_clicked",
  "workspace_opened",
  "connection_started",
  "connection_succeeded",
  "connection_failed",
  "connection_lost",
  "app_launch_requested",
  "file_upload_started",
  "app_install_requested",
  "chat_send_started",
  "bot_send_started",
  "email_code_requested",
  "email_login_started",
  "checkout_started",
  "router_checkout_started",
  "renewal_started",
  "checkout_resumed",
  "app_open_clicked",
] as const;

const operations = [
  ...appInteractions,
  "email_code_request",
  "email_login",
  "google_login",
  "checkout_redirect",
  "router_checkout_redirect",
  "renewal_redirect",
  "checkout_payment",
  "router_topup",
  "renewal_payment",
  "computer_delivery",
  "file_upload",
  "app_install_request",
  "app_install",
  "app_launch",
  "chat_send",
  "bot_send",
] as const;

const desktopOnly = new Set<string>([
  ...desktopActions,
  ...desktopInteractions,
  ...desktopInteractions.map((operation) => operation + "_started"),
]);

export type DesktopSection = (typeof desktopSections)[number];
type Surface = "site" | "web" | "desktop";
type Result = "success" | "failure" | "cancelled";
export type AnalyticsPage = (typeof pages)[number];
export type AnalyticsAction = (typeof actions)[number];
export type AnalyticsOperation = (typeof operations)[number];

const anonymousId = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

export const webPreferenceKey = "pac:analytics:v1:web";

// Older builds removed the ID on opt-out. Check for existing visits before the
// first route is saved, and leave those browsers off unless they already opted in.
function hasPreviousVisit() {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      if (localStorage.key(i)?.startsWith("pac:web:visit:")) return true;
    }
    return false;
  } catch {
    return true;
  }
}

export function createAnalytics(surface: Surface, token: string, version?: string) {
  const key = surface === "web" ? webPreferenceKey : "pac:analytics:v1:" + surface;
  const configured = /^phc_[a-zA-Z0-9_-]{20,128}$/.test(token);
  const returning = surface === "web" && configured && hasPreviousVisit();
  type Client = import("./posthog.ts").PacPostHog;
  let client: Client | undefined;
  let loading: Promise<Client> | undefined;
  let lastTimestamp = 0;
  let blocked = false;

  function loadClient() {
    // Share the first import so concurrent captures resume in interaction order.
    loading ??= import("./posthog.ts")
      .then(({ PacPostHog }) => {
        client = new PacPostHog(token);
        return client;
      })
      .finally(() => {
        loading = undefined;
      });
    return loading;
  }

  function restricted() {
    return (
      !configured ||
      typeof navigator === "undefined" ||
      navigator.doNotTrack === "1" ||
      ("globalPrivacyControl" in navigator && navigator.globalPrivacyControl === true)
    );
  }

  // Read the grant on every send, including after an async import or a change in another tab.
  function grant() {
    if (restricted() || blocked) return null;
    try {
      const value = localStorage.getItem(key);
      return value && anonymousId.test(value) ? value : null;
    } catch {
      return null;
    }
  }

  function subscribe(listener: () => void) {
    const storage = (event: StorageEvent) => {
      if (event.key === null || event.key === key) listener();
    };
    window.addEventListener("storage", storage);
    window.addEventListener(key, listener);
    return () => {
      window.removeEventListener("storage", storage);
      window.removeEventListener(key, listener);
    };
  }

  function enable(enabled: boolean) {
    if (enabled && restricted()) return false;
    blocked = false;
    try {
      // oxlint-disable-next-line effecttsgo/crypto-random-uuid -- browser-only package also used by the standalone site without Effect.
      if (enabled) localStorage.setItem(key, crypto.randomUUID());
      else localStorage.setItem(key, "off");
      return true;
    } catch {
      blocked = true;
      return false;
    } finally {
      window.dispatchEvent(new Event(key));
    }
  }

  // Called only after authentication and receipt of the workspace policy.
  // A present value (including an invalid value) is never overwritten here.
  function initializeDefault(permitted: boolean) {
    if (surface !== "web" || !permitted || restricted() || blocked) return false;
    try {
      if (localStorage.getItem(key) !== null) return false;
      if (returning) {
        enable(false);
        return false;
      }
      return enable(true);
    } catch {
      return false;
    }
  }

  // The scope predicate never crosses the wire. A parked workspace and an operation
  // finishing after consent was withdrawn must not report into a new workspace.
  function scoped(allowed: () => boolean, appId?: string) {
    function send(name: string, props: Record<string, string | number>, id = grant()) {
      if (!id || !allowed() || (surface !== "desktop" && desktopOnly.has(name))) return;
      // Stamp before lazy loading. PostHog can receive separate requests out of order.
      // oxlint-disable-next-line effecttsgo/global-date -- the stateless browser SDK accepts a native Date.
      const timestamp = new Date(Math.max(Date.now(), lastTimestamp + 1));
      lastTimestamp = timestamp.getTime();
      const capture = async () => {
        const active = client ?? (await loadClient());
        if (grant() !== id || !allowed()) return;
        await active.capture(
          id,
          "pac_" + name,
          {
            surface,
            distribution: "community",
            ...(surface === "desktop" ? { usage_version: 2 } : {}),
            ...(surface === "desktop" && appId !== undefined
              ? { app_kind: desktopAppKind(appId) }
              : {}),
            ...(version && /^\d{1,5}\.\d{1,5}\.\d{1,8}$/.test(version)
              ? { app_version: version }
              : {}),
            ...props,
          },
          timestamp,
        );
      };
      // Network and SDK failures never block navigation or the user's operation.
      void capture().catch(() => {});
    }
    function page(value: AnalyticsPage) {
      if (pages.includes(value)) send("page_viewed", { page: value });
    }
    function section(value: DesktopSection) {
      if (surface === "desktop" && desktopSections.includes(value))
        send("section_viewed", { section: value });
    }
    function action(name: AnalyticsAction) {
      if (actions.includes(name)) send(name, {});
    }
    function outcome(operation: AnalyticsOperation, result: Result, elapsed: number, id = grant()) {
      if (!operations.includes(operation) || !["success", "failure", "cancelled"].includes(result))
        return;
      if (!Number.isFinite(elapsed)) return;
      send(
        operation,
        { result, duration_ms: Math.max(0, Math.min(Math.round(elapsed), 86_400_000)) },
        id,
      );
    }
    function measure(operation: AnalyticsOperation) {
      const id = operations.includes(operation) && allowed() ? grant() : null;
      if (!id) return () => {};
      const started = performance.now();
      let done = false;
      return (result: Result) => {
        if (done || !["success", "failure", "cancelled"].includes(result)) return;
        done = true;
        outcome(operation, result, performance.now() - started, id);
      };
    }
    return { page, section, action, measure, outcome, enabled: () => !!grant() && allowed() };
  }

  return { configured, restricted, grant, enable, initializeDefault, subscribe, scoped };
}
