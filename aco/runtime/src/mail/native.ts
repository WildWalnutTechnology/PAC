import { readRuntimeConfig } from "../ingress/module.ts";
import type { PacModule } from "../module.ts";
import { PacHttpError } from "../util.ts";
import type { MailFiles } from "./attachments.ts";
import { mailRoute, type MailRequest } from "./desktop.ts";
import { mailRequest, mailTools, type MailModuleOptions } from "./module.ts";
import { createMailReplica } from "./replica.ts";

export function createMailModule(options: MailModuleOptions = {}): PacModule {
  let replica: ReturnType<typeof createMailReplica> | undefined;
  const call: MailRequest = async (action, body) => {
    if (!replica) throw new PacHttpError(503, "not_configured", "Mail is offline.");
    return replica.call(action, body);
  };
  return {
    name: "mail",
    async start(ctx) {
      replica = createMailReplica(ctx.dataDir, (action, body) =>
        mailRequest(options, action, body),
      );
      if (options.config === undefined ? readRuntimeConfig() : options.config) replica.start();
    },
    routes: () => [mailRoute(call)],
    tools: (ctx) => mailTools({ call, files: options.files ?? ctx.getService<MailFiles>("files") }),
    async stop() {
      replica?.close();
      replica = undefined;
    },
  };
}
