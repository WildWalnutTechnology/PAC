// oxlint-disable effecttsgo/global-date -- Report the host clock on the loopback connection.
import { CONNECTION, CONNECTION_LOGINS } from "@t3tools/pac-contracts";
import { json, type PacModule } from "../module.ts";
import { parseSince, readSshJournal, todayLogins } from "./logins.ts";

export const connectionModule: PacModule = {
  name: "connection",
  routes: () => [
    {
      method: "GET",
      path: CONNECTION.ping,
      handle: async () => json({ ok: true, at: Date.now() }),
    },
    {
      method: "GET",
      path: CONNECTION_LOGINS.today,
      handle: async (_request, { url }) =>
        json(
          await todayLogins({
            since: parseSince(url.searchParams.get("since")),
            read: readSshJournal,
          }),
        ),
    },
  ],
};
