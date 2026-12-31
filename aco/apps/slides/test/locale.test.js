import assert from "node:assert/strict";
import test from "node:test";
import { appTranslator } from "@t3tools/pac-app-sdk/locale";
import english from "../public/locale-en.js";
import { searchText } from "../public/i18n.js";

const locales = ["de", "en", "es", "fr", "ja", "ko", "pl", "pt-BR", "ru", "sv", "zh"];
const slots = (text) => (text.match(/\{\d+\}/g) ?? []).sort();
const fallback = "此窗口无法使用麦克风。可在“常用命令 → 音频”中导入已有录音。";

test("command and filename search matches composed and decomposed text", () => {
  for (const label of ["오디오", "Áudio", "Présentation", "Ändra bild", "プレゼン", "Łódź"]) {
    const pasted = label.normalize("NFD").toUpperCase();
    assert.ok(searchText(label + ".pptx").includes(searchText(pasted)));
  }
  assert.notEqual(searchText("요"), searchText("오"));
});

for (const locale of locales) {
  test(locale + " preserves presentation fields and names the commands for importing audio", async () => {
    const messages = locale === "zh" ? {} : (await import("../public/locale-" + locale + ".js")).default;
    const ui = appTranslator(messages);
    if (locale !== "zh") assert.deepEqual(Object.keys(messages).sort(), Object.keys(english).sort());
    for (const [source, value] of Object.entries(messages)) {
      assert.ok(value.trim(), source);
      assert.deepEqual(slots(value), slots(source), source);
    }
    for (const item of ["常用命令", "音频"]) assert.ok(ui(fallback).includes(ui(item)), ui(fallback));
    assert.match(ui("第{0}页旁白.wav", 14), /14.*\.wav$/);
    assert.match(ui("{0} 张", 1), /^1(?: 枚|장| 张)?$/);
    assert.match(ui("· {0} 张幻灯片", 23), /23/);
    if (locale === "sv") assert.doesNotMatch(ui("· {0} 张幻灯片", 23), /bildspel/i);
    assert.notEqual(ui("柱形图"), ui("条形图"));
    assert.notEqual(ui("上一张"), ui("下一张"));
    assert.notEqual(ui("暂停"), ui("继续"));
    for (const text of ["录制本页旁白", "开始录音", "正在录音", "重新录音", "已录制　{0}"]) {
      assert.doesNotMatch(ui(text), /録画|녹화/, text);
    }
  });
}
