import { watch } from "vue";
import { pacLocale } from "./language";
import dictionaries from "./editor.json";

const messages: Record<string, string[]> = dictionaries.editor;
const index: Record<string, number> = dictionaries.index;
// Clipboard commands are registered before the editor and have no action alias.
// Keep their IDs because different commands can share one translation (e.g.
// German "Einfügen" means both "Insert" and "Paste").
const commands = new Map([
  ["editor.action.clipboardCutAction", "Cut"],
  ["editor.action.clipboardCopyAction", "Copy"],
  ["editor.action.clipboardPasteAction", "Paste"],
]);

// Run before Monaco interpolates the arguments. User documents are never looked up.
export function pacEditorLabel(source: string) {
  const dictionary = messages[pacLocale.value];
  if (!Object.hasOwn(index, source)) return source;
  // Monaco 0.43 calls the Match Case flag "Math Case" in its find command help.
  return dictionary?.[index[source]] ?? source.replace('Overrides "Math Case"', 'Overrides "Match Case"');
}

// The global command registry stores the rendered label on first import.
export function pacActionLabel(id: string, label: string, alias?: string) {
  if (alias && Object.hasOwn(index, alias)) commands.set(id, alias);
  const original = commands.get(id);
  return original ? pacEditorLabel(original) : label;
}

export function refreshEditorLabel(update: () => void) {
  watch(pacLocale, update, { immediate: true, flush: "sync" });
}
