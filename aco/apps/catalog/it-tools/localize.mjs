// Apply dictionaries to a fresh checkout before Vite precompiles its Vue messages.
import { deepStrictEqual, ok } from "node:assert/strict";
import { copyFileSync, cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import ts from "typescript";

const read = (file) => readFileSync(file, "utf8");
const readLocale = (code) => JSON.parse(read("pac/locales/" + code + ".json"));
const languages = ["en", "de", "es", "fr", "ja", "ko", "pl", "pt", "ru", "sv", "uk", "vi", "zh"];
const english = readLocale("en");
const labels = {};
const require = createRequire(import.meta.url);
const emojiData = require("unicode-emoji-json");
mkdirSync("src/pac/emoji", { recursive: true });
copyFileSync("node_modules/emojibase-data/LICENSE", "public/EMOJIBASE-LICENSE.txt");
// The tool already depends on figlet. Keep its font selector usable without a CDN.
cpSync("node_modules/figlet/fonts", "public/figlet", { recursive: true });
copyFileSync("node_modules/figlet/LICENSE.txt", "public/FIGLET-LICENSE.txt");
const slots = (text) => (text.match(/\{\d+\}/g) ?? []).sort();
const links = (text) => (text.match(/\]\([^)]+\)/g) ?? []).sort();
const inlineCode = (text) => (text.match(/\x60[^\x60]+\x60/g) ?? []).sort();

function check(group, translated, code) {
  const source = english[group];
  deepStrictEqual(Object.keys(translated).sort(), Object.keys(source).sort(), code + " " + group);
  for (const [key, text] of Object.entries(translated)) {
    const label = code + " " + key;
    ok(typeof text === "string" && text.trim(), label);
    deepStrictEqual(slots(text), slots(source[key]), label);
    deepStrictEqual(links(text), links(source[key]), label);
    deepStrictEqual(inlineCode(text), inlineCode(source[key]), label);
    if (group === "core") ok(!/[{}@|]/.test(text), label);
  }
}

function messages(core) {
  const result = Object.create(null);
  for (const [key, value] of Object.entries(core)) {
    const path = key.split(".");
    let current = result;
    const last = path.pop();
    for (const name of path) {
      current[name] ??= Object.create(null);
      current = current[name];
    }
    current[last] = value;
  }
  return result;
}

// Match only symbols in the original picker, including optional variation selectors.
function emojis(code) {
  const normal = (s) => s.replaceAll("\uFE0F", "");
  const dir = "node_modules/emojibase-data/" + code;
  const data = JSON.parse(read(dir + "/compact.json"));
  const byCharacter = new Map(data.map((item) => [normal(item.unicode), item]));
  const { groups } = JSON.parse(read(dir + "/messages.json"));
  const result = {};
  for (const [character, info] of Object.entries(emojiData)) {
    const group = groups.find((item) => item.key === info.group.toLowerCase().replaceAll(" & ", "-"));
    const entry = byCharacter.get(normal(character));
    ok(group?.message && entry?.label, code + " " + character);
    result[character] = { title: entry.label, group: group.message, keywords: entry.tags ?? [] };
  }
  writeFileSync("src/pac/emoji/" + code + ".json", JSON.stringify(result) + "\n");
}

// The ESM build ships English defaults. Read the pinned editor's bundled AMD
// dictionaries as string literals, without evaluating the modules.
function editorMessages(code, englishModules) {
  const locale = code === "zh" ? "zh-cn" : code;
  const suffix = code === "en" ? "" : "." + locale;
  const file = "node_modules/monaco-editor/min/vs/editor/editor.main.nls" + suffix + ".js";
  const program = ts.createSourceFile(file, read(file), ts.ScriptTarget.ESNext, false, ts.ScriptKind.JS);
  const data = program.statements[0].expression.arguments[1];
  ok(ts.isObjectLiteralExpression(data), file);
  const result = {};
  for (const property of data.properties) {
    const group = property.name.text;
    const values = property.initializer.elements.map((item) => {
      ok(ts.isStringLiteralLike(item), file);
      return item.text;
    });
    if (!englishModules) {
      result[group] = values;
      continue;
    }
    const keys = englishModules[group];
    deepStrictEqual(values.length, keys.length, code + " " + group);
    keys.forEach((key, index) => {
      if (!Object.hasOwn(result, key) || result[key] === key) result[key] = values[index];
    });
  }
  return result;
}

const editorEnglish = editorMessages("en");
const editorKeys = [...new Set(Object.values(editorEnglish).flat())].sort();
const bundled = new Set(["de", "es", "fr", "ja", "ko", "ru", "zh"]);
const editor = {};
for (const code of languages.filter((l) => l !== "en")) {
  const original = bundled.has(code) ? editorMessages(code, editorEnglish) : {};
  const overrides = JSON.parse(read("pac/locales/editor/" + code + ".json"));
  const result = { ...original, ...overrides };
  deepStrictEqual(Object.keys(result).sort(), editorKeys, "Editor messages for " + code);
  for (const [key, text] of Object.entries(result)) {
    ok(typeof text === "string" && text.length, key);
    deepStrictEqual(slots(text), slots(key), code + " " + key);
  }
  // Check the effective strings, including commands inherited from Monaco.
  for (const [a, b] of [
    ["Go to Next Difference", "Go to Previous Difference"],
    ["Enables bracket pair guides.", "Disables bracket pair guides."],
    ["Find Next", "Find Previous"],
    ["Undo", "Redo"],
    ["Fold", "Unfold"],
  ]) {
    ok(result[a] && result[b] && result[a] !== result[b], code + ": " + a + " / " + b);
  }
  editor[code] = editorKeys.map((key) => result[key]);
}
const index = Object.fromEntries(editorKeys.map((key, position) => [key, position]));
writeFileSync("src/pac/editor.json", JSON.stringify({ index, editor }) + "\n");
copyFileSync("node_modules/monaco-editor/LICENSE", "public/MONACO-LICENSE.txt");

// Change only the prose. Commands, regexes, links and code blocks come from upstream.
function memo(name, strings) {
  const source = read("src/tools/" + name + "/" + name + ".content.md");
  let inCode = false;
  const translate = (text) => {
    if (!Object.hasOwn(strings, text)) return text;
    const result = strings[text];
    ok(!/[\r\n|<>]/.test(result), name + ": " + text);
    return result;
  };
  return source.split("\n").map((line) => {
    if (line.startsWith("\x60\x60\x60")) inCode = !inCode;
    if (!line || inCode || line.startsWith("\x60\x60\x60")) return line;
    const split = line.indexOf(" | ");
    if (split !== -1) {
      const expression = line.slice(0, split);
      const left = expression === "Expression" ? translate(expression) : expression;
      return left + " | " + translate(line.slice(split + 3));
    }
    const prefix = line.match(/^ *(?:#+|-) /)?.[0] ?? "";
    return prefix + translate(line.slice(prefix.length));
  }).join("\n");
}

for (const code of languages) {
  const { core, ui } = readLocale(code);
  check("core", core, code);
  check("ui", ui, code);
  if (code !== "en") emojis(code);
  // JSON is also valid YAML. Use the upstream file names to avoid duplicate locale modules.
  writeFileSync("locales/" + code + ".yml", JSON.stringify(messages(core), null, 2) + "\n");
  labels[code] = { ...ui, "$git-memo": memo("git-memo", ui), "$regex-memo": memo("regex-memo", ui) };
}
writeFileSync("src/pac/ui.json", JSON.stringify(labels) + "\n");
