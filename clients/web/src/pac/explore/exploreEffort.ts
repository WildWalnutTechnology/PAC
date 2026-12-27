import type {
  ProviderOptionDescriptor,
  ProviderOptionSelection,
  ServerProviderModel,
} from "@t3tools/contracts";

// The same option names the server reads when it picks the research depth (exploreContext.ts).
const isEffortOption = (id: string) => /effort|reasoning|thinking|thought|^variant$/iu.test(id);

type EffortDescriptor = Extract<ProviderOptionDescriptor, { type: "select" }>;

/**
 * The options a new Explore chat starts with: High effort where the model offers it,
 * everything else as it was. A model without a High level keeps its own default.
 */
export function withExploreEffort(
  options: ReadonlyArray<ProviderOptionSelection> | null | undefined,
  model: Pick<ServerProviderModel, "capabilities"> | undefined,
): ReadonlyArray<ProviderOptionSelection> | undefined {
  const effort = model?.capabilities?.optionDescriptors?.find(
    (descriptor): descriptor is EffortDescriptor =>
      descriptor.type === "select" &&
      isEffortOption(descriptor.id) &&
      descriptor.options.some(({ id }) => id === "high"),
  );
  if (!effort) return options ?? undefined;
  return [
    // Ultracode runs above High, so leaving it on would hide the default.
    ...(options ?? []).filter(({ id }) => id !== effort.id && id !== "ultracode"),
    { id: effort.id, value: "high" },
  ];
}
