import { isProviderTextGenerationCapable, ProviderInstanceId } from "@t3tools/contracts";
import type { PacArtAgent, PacT3Access } from "@t3tools/pac-aco-runtime/module.ts";
import { PacHttpError } from "@t3tools/pac-aco-runtime/util.ts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import { ProviderInstanceRegistry } from "../provider/ProviderInstanceRegistry.ts";
import { ServerSettingsService } from "../serverSettings.ts";

export const makeArtAgent = Effect.fn("pac.makeArtAgent")(function* (
  engines: NonNullable<PacT3Access["listSessionEngines"]>,
) {
  const instances = yield* Effect.serviceOption(ProviderInstanceRegistry);
  const settings = yield* Effect.serviceOption(ServerSettingsService);
  if (Option.isNone(instances) || Option.isNone(settings)) return;
  const registry = instances.value;
  const config = settings.value;
  const fs = yield* FileSystem.FileSystem;
  const run = Effect.runPromiseWith(yield* Effect.context<never>());

  const list: PacArtAgent["list"] = async () => {
    const [available, registered, options] = await Promise.all([
      engines(),
      run(registry.listInstances),
      run(config.getSettings),
    ]);
    const preferred = options.defaultModelSelection;
    const agents = [];
    for (const engine of available) {
      const instance = registered.find((item) => item.instanceId === engine.instanceId);
      if (!instance?.enabled || !instance.textGeneration || !engine.defaultModel) continue;
      // Some profiles can run interactive sessions but explicitly disable
      // isolated text generation. A design brief must stay on the chosen instance.
      const snapshot = await run(instance.snapshot.getSnapshot);
      if (!isProviderTextGenerationCapable(snapshot)) continue;
      const permitted = new Set(
        snapshot.models.filter((m) => m.supportsTextGeneration !== false).map((m) => m.slug),
      );
      // The session picker truncates long inventories. Keep the user's preferred
      // model even if it falls outside those first 24.
      const preferredModel =
        preferred?.instanceId === engine.instanceId ? preferred.model : undefined;
      const models = [...new Set([engine.defaultModel, ...engine.models])].filter((m) =>
        permitted.has(m),
      );
      if (preferredModel && permitted.has(preferredModel) && !models.includes(preferredModel))
        models.push(preferredModel);
      const defaultModel =
        preferredModel && models.includes(preferredModel) ? preferredModel : models[0];
      if (!defaultModel) continue;
      agents.push({
        instanceId: engine.instanceId,
        name: engine.name,
        models,
        defaultModel,
        preferred: !!engine.projectDefault,
      });
    }
    return agents;
  };

  const reply: PacArtAgent["reply"] = async (id, model, prompt, signal) => {
    const current = (await list()).find((item) => item.instanceId === id);
    if (!current?.models.includes(model))
      throw new PacHttpError(409, "agent_unavailable", "所选 Agent 或模型已不可用，请重新选择。");
    const instanceId = ProviderInstanceId.make(id);
    const provider = await run(registry.getInstance(instanceId));
    const generation = provider?.textGeneration;
    if (!provider?.enabled || !generation)
      throw new PacHttpError(503, "agent_unavailable", "请在 PAC 设置中启用支持文本生成的 Agent。");

    // Like workSummary, use the provider's isolated, single-string operation. No project,
    // shell, MCP tools, or other conversation is attached to the user's design brief.
    const result = await run(
      Effect.gen(function* () {
        const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "pac-art-" });
        return yield* generation.generateTranscriptionPostProcessing({
          cwd,
          modelSelection: { instanceId, model },
          prompt,
        });
      }).pipe(Effect.scoped, Effect.timeout("120 seconds")),
      { signal },
    ).catch(() => null);
    if (!result?.transcription.trim())
      throw new PacHttpError(
        503,
        "agent_failed",
        "Agent 暂未返回方案，请检查登录状态、模型和额度。",
      );
    return result.transcription;
  };
  return { list, reply } satisfies PacArtAgent;
});
