import type { ModelSelection, OrchestrationV2AppThread } from "@t3tools/contracts";
import { isDelegatedAppThread } from "@t3tools/contracts";
import { exploreDepth, exploreGuide } from "@t3tools/pac-aco-runtime/harness/exploreGuide.ts";
import type { ProviderAdapterTurnMessage } from "@t3tools/provider-core/server/ProviderAdapter";
import { getProviderOptionCurrentValue, getProviderOptionDescriptors } from "@t3tools/shared/model";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../../config.ts";
import { scratchFolderRoot } from "../../project/ManagedProjectFolders.ts";
import * as ProviderInstanceRegistry from "../../provider/ProviderInstanceRegistry.ts";

type Selection = Pick<ModelSelection, "options">;
type Descriptors = Parameters<typeof getProviderOptionDescriptors>[0]["caps"]["optionDescriptors"];

const isEffortOption = (id: string) => /effort|reasoning|thinking|thought|^variant$/iu.test(id);

/** The effort a turn runs at: the user's choice, else the default the model picker shows. */
export function turnEffort(selection: Selection, descriptors: Descriptors): string | undefined {
  const options = selection.options ?? [];
  // Claude's Ultracode is a switch beside the effort and runs at the highest levels.
  if (options.some(({ id, value }) => id === "ultracode" && value === true)) return "xhigh";
  const chosen = options.find(({ id, value }) => isEffortOption(id) && typeof value === "string");
  if (chosen) return String(chosen.value);
  const shown = getProviderOptionDescriptors({ caps: { optionDescriptors: descriptors ?? [] } });
  const descriptor = shown.find(({ id, type }) => type === "select" && isEffortOption(id));
  const value = getProviderOptionCurrentValue(descriptor);
  return typeof value === "string" ? value : undefined;
}

interface Turn {
  readonly appThread: OrchestrationV2AppThread;
  readonly message: Pick<ProviderAdapterTurnMessage, "createdBy" | "text">;
  readonly modelSelection: ModelSelection;
}

/** The research instructions of a turn the user sent in Explore, or undefined anywhere else. */
export const ExploreGuide = Context.Reference<(turn: Turn) => Effect.Effect<string | undefined>>(
  "pac/ExploreGuide",
  { defaultValue: () => () => Effect.undefined },
);

export const layer = Layer.effect(
  ExploreGuide,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const sql = yield* SqlClient.SqlClient;
    const instances = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
    const root = scratchFolderRoot(config.baseDir, path);
    return Effect.fn("ExploreGuide.forTurn")(
      function* ({ appThread, message, modelSelection }: Turn) {
        if (message.createdBy !== "user" || isDelegatedAppThread(appThread)) return undefined;
        if (message.text.trimStart().startsWith("/")) return undefined;
        const [project] = yield* sql<{ workspaceRoot: string }>`
          SELECT workspace_root AS workspaceRoot FROM projection_projects
          WHERE project_id=${appThread.projectId} AND deleted_at IS NULL AND owner_bot_id IS NULL`;
        if (!project) return undefined;
        const folder = path.resolve(project.workspaceRoot);
        // As in ManagedProjectFolders, a symlinked scratch folder may be stored by its target.
        if (
          folder !== root &&
          folder !== (yield* fs.realPath(root).pipe(Effect.orElseSucceed(() => root)))
        )
          return undefined;
        const instance = yield* instances.getInstance(modelSelection.instanceId);
        const models = instance ? (yield* instance.snapshot.getSnapshot).models : [];
        const model = models.find(({ slug }) => slug === modelSelection.model);
        const effort = turnEffort(modelSelection, model?.capabilities?.optionDescriptors);
        return exploreGuide(exploreDepth(effort));
      },
      // A turn without the guide is still a normal turn.
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not prepare the Explore guide.", { cause }).pipe(
          Effect.as(undefined),
        ),
      ),
    );
  }),
);
