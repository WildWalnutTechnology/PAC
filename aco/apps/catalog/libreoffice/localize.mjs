// Run only during the image build, with the pinned Selkies and LinuxServer sources.
import assert from "node:assert/strict";
import {
  appendFileSync,
  copyFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { translations } from "../addons/selkies-dashboard/src/translations.ts";

const keys = (object) => Object.keys(object).sort();
const slots = (s) => (s.match(/\{\w+\}/g) ?? []).sort();
const text = (path) => readFileSync(path, "utf8");
const messages = (tag) => JSON.parse(text("pac/locales/" + tag + ".json"));
const original = messages("en");
const packs = {};
const lang = ["pl", "sv"];
const all = [...keys(translations), ...lang].sort();
assert.deepEqual(
  readdirSync("pac/locales").sort(),
  all.map((tag) => tag + ".json"),
);

function check(ref, value, id) {
  if (typeof ref === "string") {
    assert.ok(typeof value === "string" && value.trim(), id);
    assert.deepEqual(slots(value), slots(ref), id);
    assert.doesNotMatch(value, /[\u0000\uFFFD]|\{\d+\}/, id);
    return;
  }
  assert.deepEqual(keys(value), keys(ref), id);
  for (const k of keys(ref)) check(ref[k], value[k], id + "." + k);
}

const local = {};
const corrections = {};
for (const tag of all) {
  const pack = messages(tag);
  check(original.stream, pack.stream, tag + ".stream");
  packs[tag] = pack.stream;
  const dict = lang.includes(tag) ? pack.dashboard : translations[tag];
  check(translations.en, dict, tag + ".dashboard");
  if (lang.includes(tag)) local[tag] = dict;
  if (pack.labels) {
    assert.ok(!lang.includes(tag) && tag !== "en");
    for (const [key, translation] of Object.entries(pack.labels)) {
      let source = translations.en;
      for (const part of key.split(".")) {
        assert.ok(Object.hasOwn(source, part), tag + "." + key);
        source = source[part];
      }
      assert.equal(typeof source, "string");
      check(source, translation, tag + "." + key);
    }
    corrections[tag] = pack.labels;
  }
}
const dashboard = "addons/selkies-dashboard/src/translations.ts";
appendFileSync(dashboard, "\nObject.assign(translations, " + JSON.stringify(local) + ");\n");
appendFileSync(
  dashboard,
  "export const pacLabels: Record<string, Record<string, string>> = " +
    JSON.stringify(corrections) +
    ";\n",
);
const lib = "addons/selkies-web-core/lib/";
copyFileSync("pac/pac-language.js", lib + "pac-language.js");
writeFileSync(lib + "pac-stream.json", JSON.stringify(packs) + "\n");

// Localize the first-run templates only. Keep the stock check for an existing user menu.
const init = "etc/s6-overlay/s6-rc.d/init-selkies-config/run";
const firstRun = 'if [[ ! -f "$CONF_DIR/menu.xml" ]]; then';
const setup = text("original/" + init);
assert.equal(setup.split(firstRun).length, 2);
const codes = {
  de: "de_DE",
  es: "es_ES",
  fr: "fr_FR",
  ja: "ja_JP",
  ko: "ko_KR",
  pl: "pl_PL",
  pt: "pt_BR",
  ru: "ru_RU",
  sv: "sv_SE",
  zh_cn: "zh_CN",
};
const menuCases = [];
mkdirSync("result/defaults", { recursive: true });
for (const [tag, locale] of Object.entries(codes)) {
  const menu = messages(tag).menu;
  check(original.menu, menu, tag + ".menu");
  for (const file of ["menu.xml", "menu_wayland.xml"]) {
    let body = text(join("original/defaults", file));
    const terminal = file === "menu.xml" ? "Terminal" : "foot";
    for (const [source, label] of [
      ["MENU", menu.title],
      [terminal, menu.terminal],
      ["File Manager", menu.files],
    ]) {
      const token = 'label="' + source + '"';
      assert.equal(body.split(token).length, 2);
      assert.doesNotMatch(label, /[<>"&\r\n]/);
      body = body.replace(token, () => 'label="' + label + '"');
    }
    writeFileSync(join("result/defaults", file + "." + locale), body);
  }
  menuCases.push("    " + locale + '.UTF-8) DEF_MENU="$DEF_MENU.' + locale + '" ;;');
}
mkdirSync(join("result", init, ".."), { recursive: true });
const select = [firstRun, '  case "$LC_ALL" in', ...menuCases, "  esac"].join("\n");
writeFileSync(
  join("result", init),
  setup.replace(firstRun, () => select),
  { mode: 0o755 },
);
