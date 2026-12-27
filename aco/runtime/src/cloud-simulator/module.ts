import {
  CLOUD_SIMULATOR,
  type CloudSimulatorInstallRequest,
  type CloudSimulatorStatus,
} from "@t3tools/pac-contracts";

import { json, type PacModule } from "../module.ts";
import { KeyedMutex, PacHttpError, readJson } from "../util.ts";
import { cloudSimulatorHost } from "./host.ts";

export interface CloudSimulatorHost {
  check(): Promise<CloudSimulatorStatus>;
  install(signal: AbortSignal): Promise<void>;
  remove(): Promise<void>;
}

export function createCloudSimulatorModule(makeHost = cloudSimulatorHost): PacModule {
  const mutex = new KeyedMutex();
  let installation:
    | {
        status: CloudSimulatorStatus;
        cancellation: AbortController;
        done: Promise<void>;
      }
    | undefined;
  let failed = false;
  const installing = () => installation?.status;

  return {
    name: "cloud-simulator",
    async stop() {
      installation?.cancellation.abort();
      await installation?.done;
    },
    routes(ctx) {
      const host: CloudSimulatorHost = makeHost(ctx.homeDir);
      const status = async (): Promise<CloudSimulatorStatus> => {
        const active = installing();
        if (active) return active;
        const result = await host.check();
        return (
          installing() ??
          (failed && result.state === "ready" ? { ...result, state: "failed" } : result)
        );
      };

      return [
        {
          method: "GET",
          path: CLOUD_SIMULATOR.status,
          handle: async () => json(await status(), 200, { "cache-control": "no-store" }),
        },
        {
          method: "POST",
          path: CLOUD_SIMULATOR.install,
          handle: async (request) => {
            const body = await readJson<Partial<CloudSimulatorInstallRequest> | null>(request);
            if (body?.acceptSdkTerms !== true) {
              throw new PacHttpError(
                400,
                "sdk_terms_required",
                "Accept the Android SDK terms to install.",
              );
            }
            const contentType = request.headers
              .get("content-type")
              ?.split(";")[0]
              ?.trim()
              .toLowerCase();
            if (contentType !== "application/json") {
              throw new PacHttpError(
                415,
                "unsupported_media_type",
                "Send the SDK consent as JSON.",
              );
            }
            return mutex.run("simulator", async () => {
              const current = await status();
              if (current.state !== "ready" && current.state !== "failed") return json(current);
              failed = false;
              const cancellation = new AbortController();
              const next = { ...current, state: "installing" } satisfies CloudSimulatorStatus;
              const done = host.install(cancellation.signal).then(
                () => {
                  installation = undefined;
                },
                (error: unknown) => {
                  installation = undefined;
                  failed = true;
                  ctx.log.warn("Cloud Android simulator installation failed", {
                    error: String(error).slice(0, 2_000),
                  });
                },
              );
              installation = { status: next, cancellation, done };
              return json(next, 202);
            });
          },
        },
        {
          method: "DELETE",
          path: CLOUD_SIMULATOR.remove,
          handle: () =>
            mutex.run("simulator", async () => {
              const current = await status();
              if (current.state === "installing") {
                throw new PacHttpError(
                  409,
                  "simulator_installing",
                  "Wait for installation to finish.",
                );
              }
              if (current.state === "installed") await host.remove();
              failed = false;
              return json(await status());
            }),
        },
      ];
    },
  };
}

export const cloudSimulatorModule = createCloudSimulatorModule();
