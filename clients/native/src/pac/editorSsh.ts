import { buildRemoteOpenUrl, EDITORS } from "@t3tools/contracts";
import type { PacEditorRequest } from "@t3tools/pac-bridge";
import { computerIdFromAlias } from "@t3tools/pac-connection/routeFiles";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import type { MessageBoxOptions } from "electron";
import { msg } from "gt-i18n";
import { m } from "../i18n/messages.ts";
import { editorSshConfig, hasEditorRoute, missingSshExtension } from "./editorSshConfig.ts";
import type { PacRoutes, PreparedRoute } from "./routes.ts";

interface EditorTarget {
  readonly name: string;
  /** Account, lock and connection policy at the time of the click. */
  readonly current: () => boolean;
  readonly allowed: (route: PreparedRoute) => boolean;
}

interface EditorHost {
  readonly home: string;
  readonly routes: PacRoutes;
  readonly target: (id: string, action: PacEditorRequest["action"]) => EditorTarget | null;
  readonly open: (url: string) => Effect.Effect<boolean>;
}

export interface EditorWindow {
  readonly trusted: () => boolean;
  readonly show: (options: MessageBoxOptions) => Effect.Effect<number>;
}

const app = "PAC";
const file = "~/.ssh/config";

// The editor owns the server transfer. Explain how to recover without reading or modifying
// the user's settings, including when the route was already granted through another editor.
function cursorTransferHelp(editor: string) {
  const error = "EPIPE";
  const setting = "remote.SSH.localServerDownload";
  const always = "always";
  const auto = "auto";
  return m(
    msg`If ${{ editor }} reports ${{ error }} during upload, search for ${{ setting }} in its settings. If set to ${{ always }}, switch to ${{ auto }} and retry. This lets all SSH hosts try downloading the server directly first.`,
  );
}

export const makeEditorSsh = Effect.fn("PacDesktop.makeEditorSsh")(function* (host: EditorHost) {
  // Different computers and editors all update the same file. Keep one dialog visible at a time.
  const gate = yield* Semaphore.make(1);
  const pending = new Map<string, { current: () => boolean; result: Effect.Effect<boolean> }>();

  return Effect.fn("PacDesktop.editorSsh")(function* (
    request: PacEditorRequest,
    owner: EditorWindow,
  ) {
    if (!owner.trusted()) return false;
    const { alias } = request;
    const id = computerIdFromAlias(alias);
    if (!id) return false;
    const definition = EDITORS.find((item) => item.id === request.editor);
    const editor = definition?.label ?? app;
    const url =
      request.action === "open"
        ? buildRemoteOpenUrl({
            editor: request.editor,
            host: alias,
            username: "pac",
            absolutePath: request.absolutePath,
            pathStyle: "posix",
            isFile: request.isFile,
          })
        : undefined;
    if (
      request.action === "open" &&
      (!url || !request.absolutePath.startsWith("/") || /[\0\r\n]/u.test(request.absolutePath))
    )
      return false;
    const key = url ?? alias;
    const previous = pending.get(key);
    if (previous?.current()) return yield* previous.result;

    const session = host.routes.sessionFor(id);
    const target = host.target(id, request.action);
    const current = () => owner.trusted() && session.isCurrent() && target?.current() === true;
    const ready = () => {
      const route = host.routes.current(id);
      return (
        current() &&
        route !== null &&
        Number.isFinite(route.preparedAt) &&
        route.configFile === session.configFile &&
        target?.allowed(route) === true
      );
    };
    const show = (options: MessageBoxOptions) =>
      owner.trusted() ? owner.show({ defaultId: 0, cancelId: 0, ...options }) : Effect.succeed(0);
    const warn = (detail: string) =>
      show({
        type: "warning",
        message: url ? m(msg`Could not open ${{ editor }}`) : m(msg("Editor SSH access")),
        detail,
      }).pipe(Effect.as(false));
    const reconnect = () =>
      warn(m(msg`Reconnect to the cloud computer in ${{ app }} and try again.`));
    const conflict = () =>
      warn(
        m(
          msg`Check that ${{ file }} is writable and the rule for ${{ alias }} comes before other SSH settings.`,
        ),
      );

    const launch = Effect.gen(function* () {
      if (!target || !current()) return yield* reconnect();
      const { name } = target;
      if (request.action === "open") {
        const extension = yield* Effect.promise(() =>
          missingSshExtension(host.home, request.editor),
        );
        if (!current()) return false;
        if (extension) {
          const response = yield* show({
            type: "info",
            message: m(msg`SSH extension not found in ${{ editor }}`),
            detail: m(
              msg`Search for ${{ extension }} in Extensions and install it, then try again. If another profile already has SSH support, you can continue.`,
            ),
            buttons: [m(msg("Cancel")), m(msg("Open anyway"))],
          });
          if (response !== 1 || !current()) return false;
        }
      }
      const readConfig = () =>
        Effect.promise(() =>
          editorSshConfig(host.home, alias, session.configFile).catch(() => null),
        );
      const config = yield* readConfig();
      if (!current()) return false;
      if (!config) return yield* conflict();
      const withHelp = (text: string) =>
        request.editor === "cursor" ? text + "\n\n" + cursorTransferHelp(editor) : text;
      if (!url) {
        if (!config.installed) {
          yield* show({
            type: "info",
            message: m(msg`No editor SSH rule for ${{ name }}.`),
            detail: withHelp(
              m(
                msg`Open a project in an editor to allow access. Keep ${{ app }} running while connected.`,
              ),
            ),
          });
          return false;
        }
        const remove = yield* show({
          type: "info",
          message: m(msg`Editor SSH access is enabled for ${{ name }}`),
          detail: withHelp(
            m(
              msg`Keep ${{ app }} running while connected. Removing access deletes only the rule for ${{ alias }} from ${{ file }}. Existing sessions stay connected.`,
            ),
          ),
          buttons: [m(msg("Close")), m(msg("Remove"))],
        });
        if (remove !== 1 || !current()) return false;
        if (yield* Effect.promise(() => config.update(current).catch(() => false))) return true;
        return yield* conflict();
      }
      // A cold session may have no route yet. Rebuild missing files through the account and
      // policy checks used by the normal PAC connection, never via public DNS.
      const hasRoute = () => {
        const route = host.routes.current(id);
        return route ? Effect.promise(() => hasEditorRoute(route)) : Effect.succeed(false);
      };
      if (!ready() || !(yield* hasRoute())) {
        if (!current()) return false;
        const restored = yield* Effect.promise(() =>
          host.routes.prepare(id, { fresh: true }).then(
            () => true,
            () => false,
          ),
        );
        if (!restored || !ready() || !(yield* hasRoute())) return yield* reconnect();
      }
      if (!ready()) return yield* reconnect();
      if (!config.installed) {
        const response = yield* show({
          type: "question",
          message: m(msg`Allow editors to connect to ${{ name }} over SSH?`),
          detail: withHelp(
            m(
              msg`${{ app }} will back up ${{ file }} and add a rule for this computer only. Keep ${{ app }} open while using ${{ editor }}.`,
            ),
          ),
          buttons: [m(msg("Cancel")), m(msg("Allow"))],
        });
        if (response !== 1) return false;
        if (!ready() || !(yield* hasRoute())) return yield* reconnect();
        if (!(yield* Effect.promise(() => config.update(ready).catch(() => false)))) {
          if (!ready()) return yield* reconnect();
          return yield* conflict();
        }
      }
      // An existing rule can be edited or removed while a cold route is being restored.
      if (!(yield* readConfig())?.installed) return yield* conflict();
      if (!ready()) return yield* reconnect();
      if (yield* host.open(url)) return true;
      return yield* warn(
        m(msg`Check that ${{ editor }} is installed and supports remote SSH links.`),
      );
    });
    const result = yield* Effect.cached(
      launch.pipe(
        gate.withPermits(1),
        Effect.ensuring(
          Effect.sync(() => {
            if (pending.get(key)?.current === current) pending.delete(key);
          }),
        ),
      ),
    );
    pending.set(key, { current, result });
    return yield* result;
  });
});
