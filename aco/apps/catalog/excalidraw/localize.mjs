// The upstream selector hides incomplete languages. Keep its threshold intact.
import { readFileSync, writeFileSync } from "node:fs";
import { deepStrictEqual, ok } from "node:assert/strict";

const directory = "packages/excalidraw/locales";
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const write = (file, values) => writeFileSync(file, JSON.stringify(values, null, 2) + "\n");
const english = read(directory + "/en.json");
// Include previously hard-coded controls in the upstream translator and fallback types.
english.pac = read("pac-locales/en.json");
write(directory + "/en.json", english);
const percentages = read(directory + "/percentages.json");
const languages = [
  "de-DE", "es-ES", "fr-FR", "hi-IN", "it-IT", "ja-JP", "ko-KR", "nl-NL",
  "pl-PL", "pt-BR", "ro-RO", "ru-RU", "sk-SK", "sv-SE", "tr-TR", "zh-CN",
];

function apply(source, target, patch, language, prefix = "") {
  for (const [key, value] of Object.entries(source)) {
    const path = prefix + key;
    if (typeof value !== "string") {
      target[key] ??= {};
      apply(value, target[key], patch, language, path + ".");
      continue;
    }
    if (Object.hasOwn(patch, path)) {
      target[key] = patch[path];
      delete patch[path];
    }
    const text = target[key];
    const label = language + ": " + path;
    ok(typeof text === "string" && text.trim(), label);
    const slots = (s) => (s.match(/\{\{[^{}]+\}\}/g) ?? []).sort();
    const markup = (s) => s.match(/<\/?[a-zA-Z][\w.]*>/g) ?? [];
    deepStrictEqual(slots(text), slots(value), label);
    deepStrictEqual(markup(text), markup(value), label);
  }
}

for (const language of languages) {
  const file = directory + "/" + language + ".json";
  const messages = read(file);
  const patch = read("pac-locales/" + language + ".json");
  apply(english, messages, patch, language);
  deepStrictEqual(Object.keys(patch), [], "Unknown translation keys for " + language);
  write(file, messages);
  percentages[language] = 100;
}
write(directory + "/percentages.json", percentages);
