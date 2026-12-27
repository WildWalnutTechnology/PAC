// oxlint-disable effecttsgo/global-date -- Cache timestamps outside Effect.
/** 04 · 4.10: this environment's capability labels over HTTP and as a PAC tool. */
import { SYSTEM } from "@t3tools/pac-contracts";

import { json, pacError, type PacModule, type PacRuntimeContext } from "../module.ts";
import { localCliAuthorized } from "../cliToken.ts";
import { contributeSessionMachineContext } from "../harness/sessionContext.ts";
import { isRecord, PacHttpError, readBoundedJson } from "../util.ts";
import { createDoctor } from "./doctor.ts";
import { machineGuide } from "./machineGuide.ts";
import {
  probeCapabilities,
  satisfies,
  type EnvironmentCapabilities,
  type Run,
} from "./capabilities.ts";

export interface EnvironmentService {
  guide(threadId: string, homeBotId?: string): string | undefined;
  doctor: ReturnType<typeof createDoctor>;
  capabilities: () => Promise<EnvironmentCapabilities>;
  satisfies: typeof satisfies;
}

export function createEnvironmentModule(options: { run?: Run; ttlMs?: number } = {}): PacModule {
  const ttl = options.ttlMs ?? 10 * 60_000;
  let cache: { at: number; value: Promise<EnvironmentCapabilities> } | undefined;
  const capabilities = () => {
    if (!cache || Date.now() - cache.at > ttl)
      cache = { at: Date.now(), value: probeCapabilities(options.run) };
    return cache.value;
  };
  let removeGuide: (() => void) | undefined;
  let service: EnvironmentService | undefined;
  const doctor = (desktop: boolean) => {
    if (!service) throw new PacHttpError(503, "unavailable", "ACO diagnostics unavailable.");
    return service.doctor(desktop);
  };
  const diagnose = async (request: Request) => {
    const body = request.body ? await readBoundedJson(request, 512) : {};
    if (
      !isRecord(body) ||
      Object.keys(body).some((key) => key !== "desktop") ||
      (body.desktop !== undefined && typeof body.desktop !== "boolean")
    )
      throw new PacHttpError(400, "invalid_argument", "Expected an optional desktop boolean.");
    return json(await doctor(body.desktop === true), 200, { "cache-control": "no-store" });
  };
  return {
    name: "environment",
    async start(ctx: PacRuntimeContext) {
      const guide = (threadId: string, homeBotId?: string) => {
        try {
          return machineGuide(ctx, threadId, homeBotId);
        } catch {
          // A failed identity or policy lookup must neither broaden access nor block the turn.
          return undefined;
        }
      };
      service = { capabilities, satisfies, doctor: createDoctor(ctx, options.run), guide };
      removeGuide = contributeSessionMachineContext(guide);
    },
    async stop() {
      removeGuide?.();
      removeGuide = undefined;
      cache = undefined;
      service = undefined;
    },
    service: () => service,
    routes: () => [
      { method: "GET", path: SYSTEM.capabilities, handle: async () => json(await capabilities()) },
      { method: "POST", path: SYSTEM.doctor, auth: "session", handle: diagnose },
      {
        method: "POST",
        path: "/pac/cli/doctor",
        auth: false,
        handle: async (request) =>
          localCliAuthorized(request)
            ? diagnose(request)
            : pacError(401, "unauthorized", "bad CLI token"),
      },
    ],
    tools: () => [
      {
        name: "pac_environment_capabilities",
        description:
          "Capability labels of this computer (OS, GPU, toolchains such as cuda/docker/go). Pass `require` to check labels like gpu:nvidia or tool:cuda before choosing where to run work.",
        inputSchema: {
          type: "object",
          properties: {
            require: {
              type: "array",
              items: { type: "string" },
              description: "Labels that must all be present.",
            },
          },
        },
        readOnly: true,
        approval: "never",
        handler: async (args) => {
          const caps = await capabilities();
          const required = Array.isArray(args.require)
            ? args.require.filter((item): item is string => typeof item === "string")
            : [];
          return required.length > 0
            ? { ...caps, satisfies: satisfies(caps, required), required }
            : caps;
        },
      },
      {
        name: "pac_system_doctor",
        description:
          "Run fresh ACO module, storage, local Docker engine and desktop dependency checks. No personal data or screen is returned. Live desktop tests are available to the user in PAC App or pac doctor --desktop.",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        readOnly: true,
        approval: "never",
        handler: async (args) => {
          if (Object.keys(args).length)
            throw new PacHttpError(400, "invalid_argument", "This check takes no arguments.");
          return doctor(false);
        },
      },
    ],
  };
}

export const environmentModule = createEnvironmentModule();
