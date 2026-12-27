import { isReasoningSelect } from "@t3tools/client-runtime/model-traits";
import type { ProviderOptionDescriptor } from "@t3tools/contracts";
import { msg, type Msg } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";

/** The composer's short label can include two different "Standard" values.
 * In settings, pair each value with its control and omit the sole access option. */
export function codexSettingsSummary(
  descriptors: ReadonlyArray<ProviderOptionDescriptor>,
  current: (descriptor: ProviderOptionDescriptor) => string | undefined,
  resolve: MessageResolver,
): string | undefined {
  const parts: string[] = [];
  for (const descriptor of descriptors) {
    if (descriptor.type !== "select") return;
    if (descriptor.id === "cyberAccessProgram" && descriptor.options.length === 1) continue;
    if (!["reasoningEffort", "serviceTier", "cyberAccessProgram"].includes(descriptor.id)) return;
    const value = current(descriptor);
    if (!value) return;
    const name =
      descriptor.id === "reasoningEffort"
        ? resolve(msg({ context: "model option name" })`Reasoning`)
        : descriptor.label;
    parts.push(`${name} ${value}`);
  }
  return parts.length ? parts.join(" · ") : undefined;
}

// Only translate recognized controls and display strings. Agent names, custom
// presets, permission descriptions and provider IDs must round-trip unchanged.
const levels = new Map<string, string | Msg>([
  ["Default", msg({ context: "marks the default option" })`Default`],
  ["Off", msg({ context: "option state" })`Off`],
  ["Minimal", msg({ context: "reasoning level" })`Minimal`],
  ["Low", msg({ context: "reasoning level" })`Low`],
  ["Medium", msg({ context: "reasoning level" })`Medium`],
  ["High", msg({ context: "reasoning level" })`High`],
  ["Extra High", msg({ context: "reasoning level" })`Extra High`],
  ["Extra", msg({ context: "reasoning level" })`Extra`],
  ["Max", msg({ context: "reasoning level" })`Max`],
  ["Ultra", msg({ context: "reasoning level" })`Ultra`],
  ["Persistent", msg({ context: "reasoning level" })`Persistent`],
]);

export function localizeModelOption(
  descriptor: ProviderOptionDescriptor,
  resolve: MessageResolver,
): ProviderOptionDescriptor {
  if (descriptor.type === "boolean") {
    if (descriptor.id === "fastMode" && ["Fast", "Fast Mode"].includes(descriptor.label)) {
      return { ...descriptor, label: resolve(msg({ context: "model option name" })`Speed`) };
    }
    if (descriptor.id === "thinking" && descriptor.label === "Thinking") {
      return { ...descriptor, label: resolve(msg({ context: "model option name" })`Thinking`) };
    }
    return descriptor;
  }
  if (
    descriptor.id === "contextWindow" &&
    ["Context", "Context Window"].includes(descriptor.label)
  ) {
    return { ...descriptor, label: resolve(msg("Context window")) };
  }
  if (descriptor.id === "agent" && descriptor.label === "Agent") {
    return { ...descriptor, label: resolve(msg({ context: "model option name" })`Agent`) };
  }
  if (descriptor.role === "mode" && ["Session Mode", "Mode"].includes(descriptor.label)) {
    return { ...descriptor, label: resolve(msg("Session mode")) };
  }
  const effort =
    isReasoningSelect(descriptor) &&
    ["Reasoning", "Thinking", "Effort", "Reasoning Effort", "Thinking Level"].includes(
      descriptor.label,
    );
  const speed = descriptor.id === "serviceTier" && descriptor.label === "Service Tier";
  const access = descriptor.id === "cyberAccessProgram" && descriptor.label === "Cyber Access";
  if (!effort && !speed && !access) return descriptor;
  return {
    ...descriptor,
    label: effort
      ? resolve(msg("Reasoning effort"))
      : speed
        ? resolve(msg({ context: "model option name" })`Speed`)
        : resolve(msg({ context: "Codex access program" })`Cyber Access`),
    options: descriptor.options.map((option) => {
      const label = effort
        ? levels.get(option.label)
        : option.label === "Standard"
          ? msg({ context: "speed tier" })`Standard`
          : speed && option.label === "Fast" && ["fast", "priority"].includes(option.id)
            ? msg({ context: "speed tier" })`Fast`
            : speed && option.id === "ultrafast" && option.label === "Ultrafast"
              ? msg("Ultrafast")
              : undefined;
      if (!label) return option;
      return {
        ...option,
        label: resolve(label),
        ...(speed && option.description === "2x speed, increased usage"
          ? { description: resolve(msg("2x speed, increased usage")) }
          : {}),
      };
    }),
  };
}
