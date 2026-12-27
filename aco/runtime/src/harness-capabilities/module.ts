/**
 * AIOS reads the Harnesses' own MCP, skill and plugin inventories on each request so
 * newly installed entries show up on refresh.
 */
import { HARNESS_CAPABILITIES } from "@t3tools/pac-contracts";

import { json, type PacModule } from "../module.ts";
import { requireString } from "../util.ts";
import { botSkills } from "../skills/catalog.ts";
import { capabilityCatalog } from "./catalog.ts";
import { scanHarnessMcpServers, scanHarnessPlugins, scanHarnessSkills } from "./scan.ts";

export const harnessCapabilitiesModule: PacModule = {
  name: "harness-capabilities",
  tools: (ctx) => [
    {
      name: "pac_servers_search",
      description:
        'Find MCP connectors on this computer by name, whoever added them. managedBy "aco": its tools are PAC tools (find them with pac_tools_search). managedBy "harness": installed in the listed Harnesses (sources); the user can select it in a Bot\'s run settings.',
      inputSchema: {
        type: "object",
        properties: { query: { type: "string" } },
        required: ["query"],
        additionalProperties: false,
      },
      readOnly: true,
      handler: async (args) => {
        const query = requireString(args, "query").toLowerCase();
        const { capabilities } = await capabilityCatalog(ctx);
        return {
          servers: capabilities
            .flatMap((entry): Array<Record<string, unknown>> => {
              if (entry.kind !== "mcp" || !entry.name.toLowerCase().includes(query)) return [];
              if (entry.managedBy === "aco")
                return entry.enabled
                  ? [{ name: entry.name, managedBy: "aco", tools: entry.tools ?? 0 }]
                  : [];
              // A Bot can be given a connector only from a Harness it can run on, on for every project.
              const sources = [
                ...new Set(
                  (entry.origins ?? [])
                    .filter(
                      (o) =>
                        !o.disabled &&
                        !o.project &&
                        (o.source === "codex" || o.source === "claude"),
                    )
                    .map((o) => o.source),
                ),
              ];
              return sources.length ? [{ name: entry.name, managedBy: "harness", sources }] : [];
            })
            .slice(0, 20),
        };
      },
    },
  ],
  routes: (ctx) => [
    {
      method: "GET",
      path: HARNESS_CAPABILITIES.catalog,
      handle: async () => json(await capabilityCatalog(ctx)),
    },
    {
      method: "GET",
      path: HARNESS_CAPABILITIES.botSkills,
      handle: async () =>
        json({
          skills: (await botSkills(ctx)).map(({ key, name, description }) => ({
            key,
            name,
            description,
          })),
        }),
    },
    {
      method: "GET",
      path: HARNESS_CAPABILITIES.mcpServers,
      handle: async () =>
        json(await scanHarnessMcpServers({ home: ctx.homeDir, env: process.env })),
    },
    {
      method: "GET",
      path: HARNESS_CAPABILITIES.skills,
      handle: async () => json(await scanHarnessSkills({ home: ctx.homeDir, env: process.env })),
    },
    {
      method: "GET",
      path: HARNESS_CAPABILITIES.plugins,
      handle: async () => json(await scanHarnessPlugins({ home: ctx.homeDir, env: process.env })),
    },
  ],
};
