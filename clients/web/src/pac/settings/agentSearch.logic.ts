import { type ServerProvider } from "@t3tools/contracts";
import { mSource, msg, type Msg } from "gt-react";
import { agentBrand, agentLabel } from "./agentTargets.logic";
import { harnessState } from "./data.logic";
import { harnessUpdateRows } from "./harnessUpdates.logic";
import type { NavSearchMatch } from "./settingsSearch.logic";

export const cleanSearch = (text: string) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s._/·&-]+/gu, "");

const actions = {
  update: msg("update|updates|upgrade|install update|check for updates|version|harness update"),
  setup: msg("add|add agent|install|enable|login|log in|sign in|sign out|connect|setup|authorize"),
  manage: msg("manage|configure|settings|account|accounts|switch account|API key|key"),
  models: msg("model|models|model list|manage models"),
  addModel: msg("add model|add a model|custom model|add custom model"),
  usage: msg("usage|limits|quota"),
};
const stateLabels = {
  ready: msg("Signed in"),
  checking: msg("Checking…"),
  disabled: msg("Not enabled"),
  "not-installed": msg("Install"),
  "signed-out": msg("Sign in"),
  error: msg("Check setup"),
  unknown: msg("Check setup"),
};
type Action = keyof typeof actions;

export function searchAgents(
  term: string,
  providers: readonly ServerProvider[],
  translate: (message: string | Msg) => string,
): NavSearchMatch[] {
  if (providers.length === 0) return [];
  const matches = providers.flatMap((provider) => {
    const label = agentLabel(provider, providers);
    const alias = [
      label,
      provider.displayName,
      agentBrand(provider),
      provider.instanceId,
      provider.driver,
      provider.driver === "claudeAgent" ? "Claude Code" : null,
      provider.driver === "codex" ? "ChatGPT" : null,
    ]
      .filter((name): name is string => !!name)
      .map(cleanSearch)
      .filter((name) => name && (term.startsWith(name) || term.endsWith(name)))
      .toSorted((a, b) => b.length - a.length)[0];
    if (!alias) return [];
    const verb = term.replace(alias, "");
    const action = verb
      ? (Object.keys(actions) as Action[]).find((key) => {
          const words = actions[key];
          return [translate(words), mSource(words)].some((list) =>
            list.split("|").some((word) => cleanSearch(word) === verb),
          );
        })
      : "overview";
    return action ? [{ provider, label, action, length: alias.length }] : [];
  });
  if (matches.length === 0) return [];
  const longest = Math.max(...matches.map((item) => item.length));
  const accounts = matches
    .filter((item) => item.length === longest)
    .toSorted((a, b) => Number(b.provider.enabled) - Number(a.provider.enabled));
  const results: NavSearchMatch[] = [];
  const seen = new Set<string>();
  const updateRows = harnessUpdateRows(providers);
  const append = (title: string, subpath: string, sectionLabel: string, targetId?: string) => {
    const key = targetId ?? subpath;
    if (seen.has(key)) return;
    seen.add(key);
    results.push({ key, subpath, title, sectionLabel, ...(targetId ? { targetId } : {}) });
  };
  for (const { provider, label, action } of accounts) {
    const id = provider.instanceId;
    const state = harnessState(provider);
    const status = translate(stateLabels[state]);
    const update = updateRows.find(
      (row) =>
        row.provider.instanceId === id || (row.shared && row.provider.driver === provider.driver),
    );
    const setup = () =>
      append(
        label,
        `agents/${state === "disabled" ? "manage" : "tools"}/${id}`,
        `${translate(msg({ context: "PAC Agent settings tab" })`Agents`)} · ${status}`,
        `agent-${id}`,
      );
    if (action === "overview" || action === "setup" || state === "disabled") {
      setup();
    } else if (action === "update") {
      if (update)
        append(
          `${translate(msg("Agent tool updates"))} · ${label}`,
          `agents/updates/${id}`,
          translate(msg("Models & Agents")),
          `agent-update-${update.provider.instanceId}`,
        );
      else setup();
    } else if (action === "manage") {
      append(
        label,
        `agents/manage/${id}`,
        translate(msg("Account and configuration")),
        `agent-${id}`,
      );
    } else if (action === "usage") {
      append(translate(msg("Usage limits")), `agents/usage/${id}`, label);
    } else {
      const add = action === "addModel";
      append(
        add ? translate(msg("Add a model")) : translate(msg("Models")),
        `agents/models/${id}`,
        label,
        add && accounts.length === 1 ? "add-model" : undefined,
      );
    }
  }
  for (const { provider, label, action } of accounts) {
    if (action !== "overview" || !provider.enabled) continue;
    const id = provider.instanceId;
    const row = updateRows.find(
      (item) =>
        item.provider.instanceId === id ||
        (item.shared && item.provider.driver === provider.driver),
    );
    if (row)
      append(
        translate(msg("Agent tool updates")),
        `agents/updates/${id}`,
        label,
        `agent-update-${row.provider.instanceId}`,
      );
    append(translate(msg("Models")), `agents/models/${id}`, label);
    append(translate(msg("Account and configuration")), `agents/manage/${id}`, label);
  }
  return results;
}
