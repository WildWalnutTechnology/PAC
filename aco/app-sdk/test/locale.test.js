import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import {
  appErrorTranslator,
  appLocale,
  appTranslator,
  appVisitorLabel,
  fileTime,
  loadAppLocale,
} from "../src/locale.js";

NodeTest.test("only displays translated labels for the gateway's default identities", () => {
  const ui = appTranslator({ 你: "Du", 访客: "Gast", 文件: "Datei" });
  const owner = Object.freeze({ kind: "user", id: "owner", label: "你" });
  const guest = Object.freeze({ kind: "guest", id: "guest-3", label: "访客" });
  NodeAssert.equal(appVisitorLabel(ui, owner), "Du");
  NodeAssert.equal(appVisitorLabel(ui, guest), "Gast");
  NodeAssert.equal(appVisitorLabel(ui, { ...guest, kind: "user", id: "local" }), "Gast");
  NodeAssert.equal(appVisitorLabel(ui, { ...owner, id: "someone" }), "你");
  NodeAssert.equal(appVisitorLabel(ui, { ...guest, kind: "bot" }), "访客");
  NodeAssert.equal(appVisitorLabel(ui, { ...owner, label: "文件" }), "文件");
});

NodeTest.test(
  "only interpolates recognized server errors, leaving names and other diagnostics intact",
  () => {
    const ui = appTranslator({
      "没有这份文档：{0}": "Document not found: {0}",
      "已经有叫「{0}」的工作表": "A sheet named “{0}” already exists.",
      禁止访问: "Access denied",
    });
    const error = appErrorTranslator(ui, ["没有这份文档：{0}", "已经有叫「{0}」的工作表"]);
    NodeAssert.equal(error("禁止访问"), "Access denied");
    NodeAssert.equal(error("没有这份文档：禁止访问"), "Document not found: 禁止访问");
    const name = "Alice $& {0}」的工作表\n1";
    NodeAssert.equal(
      error("已经有叫「" + name + "」的工作表"),
      "A sheet named “" + name + "” already exists.",
    );
    NodeAssert.equal(error("Custom: 没有这份文档：a"), "Custom: 没有这份文档：a");
    NodeAssert.equal(error("已经有叫「a」的工作表: unknown"), "已经有叫「a」的工作表: unknown");
    NodeAssert.equal(
      appErrorTranslator(appTranslator({}), ["没有这份文档：{0}"])("没有这份文档：a"),
      "没有这份文档：a",
    );
  },
);

NodeTest.test("the app catalog follows the launch page and rejects unknown paths", () => {
  NodeAssert.equal(appLocale("zh-Hans"), "zh");
  NodeAssert.equal(appLocale("zh_CN"), "zh");
  NodeAssert.equal(appLocale("pt-BR"), "pt-BR");
  NodeAssert.equal(appLocale("pt-PT"), "pt-BR");
  NodeAssert.equal(appLocale("pt"), "pt-BR");
  NodeAssert.equal(appLocale(" FR-ca "), "fr");
  NodeAssert.equal(appLocale("de-DE-u-ca-gregory"), "de");
  NodeAssert.equal(appLocale("es-419"), "es");
  NodeAssert.equal(appLocale("../private"), "en");
  NodeAssert.equal(appLocale("de-../private"), "en");
  NodeAssert.equal(appLocale("zh-Hant"), "en");
  NodeAssert.equal(appLocale("zh_HK"), "en");
  NodeAssert.equal(appLocale("zh-TW"), "en");
});

NodeTest.test("reordering does not translate or re-interpolate user content", () => {
  const ui = appTranslator({ "{0} 修改了 {1}": "{1} was edited by {0}" });
  NodeAssert.equal(ui("{0} 修改了 {1}", "Ada", "$&{0}"), "$&{0} was edited by Ada");
  NodeAssert.equal(ui("{0} 项", 2), "2 项");
  NodeAssert.equal(ui("toString"), "toString");
  NodeAssert.equal(ui("constructor"), "constructor");
});

NodeTest.test("file dates follow the selected locale and invalid dates are not displayed", () => {
  NodeAssert.equal(fileTime("de", "not a date"), "");
  const now = new Date("2026-05-22T12:30:00Z");
  const past = new Date(now.getTime() - 180000);
  for (const locale of ["en", "de", "es", "fr", "ja", "ko", "pl", "pt-BR", "ru", "sv", "zh"]) {
    NodeAssert.equal(
      fileTime(locale, past.toISOString(), false, now),
      new Intl.RelativeTimeFormat(locale).format(-3, "minute"),
    );
  }
});

NodeTest.test(
  "one catalog per window, then English and the source language if chunks fail",
  async () => {
    const loaded = [];
    const load = async (locale) => {
      loaded.push(locale);
      if (locale === "sv") throw new Error("chunk missing");
      return { default: { 保存: locale === "fr" ? "Enregistrer" : "Save" } };
    };
    NodeAssert.equal((await loadAppLocale(load, "zh")).ui("保存"), "保存");
    NodeAssert.deepEqual(loaded, []);
    NodeAssert.equal((await loadAppLocale(load, "fr")).ui("保存"), "Enregistrer");
    NodeAssert.deepEqual(loaded, ["fr"]);
    const fallback = await loadAppLocale(load, "sv");
    NodeAssert.equal(fallback.uiLocale, "en");
    NodeAssert.equal(fallback.ui("保存"), "Save");
    NodeAssert.deepEqual(loaded, ["fr", "sv", "en"]);
    const invalid = await loadAppLocale(
      async (locale) => (locale === "pl" ? { default: null } : load(locale)),
      "pl",
    );
    NodeAssert.equal(invalid.uiLocale, "en");
    NodeAssert.equal(invalid.ui("保存"), "Save");
    const offline = await loadAppLocale(() => Promise.reject(new Error("offline")), "en");
    NodeAssert.equal(offline.uiLocale, "zh");
    NodeAssert.equal(offline.ui("保存"), "保存");
  },
);
