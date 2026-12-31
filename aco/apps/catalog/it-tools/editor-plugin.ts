import type { Plugin } from "vite";

// Scope these adapters to the pinned Monaco ESM build. Its AMD language packs
// are statically read by localize.mjs. No translation service is involved.
export const editorLanguage: Plugin = {
  name: "pac-editor-language",
  enforce: "pre",
  transform(code, id) {
    const file = id.split("/monaco-editor/esm/vs/")[1];
    if (!file) return;
    const inject = (name: string, updated: string) => {
      if (updated === code) throw new Error("Unexpected Monaco module " + file);
      return "import { " + name + " } from '/src/pac/editor';\n" + updated;
    };
    if (file === "nls.js") {
      return inject("pacEditorLabel", code.replace(
        "return _format(message, args);",
        "return _format(pacEditorLabel(message), args);",
      ));
    }
    // These strings normally live for the lifetime of the module, even if
    // another editor instance is created after a language change.
    if (file === "editor/contrib/find/browser/findWidget.js" ||
        /^base\/browser\/ui\/findinput\/(findInput|findInputToggles|replaceInput)\.js$/.test(file)) {
      return inject("refreshEditorLabel", code.replace(
        /^const (NLS_\w+) = (nls\.localize\(.*\));$/gm,
        "let $1; refreshEditorLabel(() => { $1 = $2; });",
      ));
    }
    if (file === "platform/actions/common/actions.js") {
      return inject("pacActionLabel", code.replace(
        "this.label = MenuItemAction_1.label(item, options);",
        "this.label = pacActionLabel(item.id, MenuItemAction_1.label(item, options));",
      ));
    }
    if (file === "editor/browser/widget/codeEditorWidget.js") {
      return inject("pacActionLabel", code.replace(
        "new InternalEditorAction(action.id, action.label,",
        "new InternalEditorAction(action.id, pacActionLabel(action.id, action.label, action.alias),",
      ));
    }
  },
};
