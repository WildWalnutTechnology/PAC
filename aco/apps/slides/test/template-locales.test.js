import assert from "node:assert/strict";
import test from "node:test";
import { appTranslator } from "@t3tools/pac-app-sdk/locale";
import JSZip from "jszip";
import { outline } from "../src/pptx.js";
import { newPresentation } from "../src/templates.js";

const headers = {
  proposal: ["设计提案", "设计方向", "下一步"],
  progress: ["项目进展", "本期进展", "下期安排"],
  research: ["研究简报", "研究问题", "研究发现"],
};
const layouts = [
  "空白", "标题幻灯片", "标题和内容", "节标题", "两栏内容",
  "比较", "仅标题", "内容与标题", "图片与标题",
];
const locales = ["de", "en", "es", "fr", "ja", "ko", "pl", "pt-BR", "ru", "sv", "zh"];

for (const locale of locales) {
  test(locale + " localizes the generated slide text and layout names", async () => {
    const messages = locale === "zh" ? {} : (await import("../public/locale-" + locale + ".js")).default;
    const ui = appTranslator(messages);
    const regional = new Intl.Locale(locale).maximize();
    const language = regional.language + "-" + regional.region;
    for (const template of ["blank", ...Object.keys(headers)]) {
      const data = await newPresentation({ template, locale });
      const archive = await JSZip.loadAsync(data);
      const layoutNames = await Promise.all(
        archive.file(/^ppt\/slideLayouts\/slideLayout\d+\.xml$/).map(async (file) =>
          (await file.async("string")).match(/<p:cSld name="([^"]+)"/)?.[1],
        ),
      );
      assert.deepEqual(new Set(layoutNames), new Set(layouts.map((name) => ui(name))));
      const first = await archive.file("ppt/slides/slide1.xml").async("string");
      assert.match(first, /<p:ph[^>]*type="subTitle"/);
      if (template === "blank") continue;
      const pages = outline(data);
      assert.deepEqual(pages.map((page) => page.text[0]), headers[template].map((key) => ui(key)));
      assert.deepEqual(pages.map((page) => page.text.length), [2, 4, 4]);
      for (const line of pages.flatMap((page) => page.text)) {
        if (locale !== "zh") assert.ok(Object.values(messages).includes(line), line);
      }
      assert.ok(first.includes('<a:rPr lang="' + language + '"'), language);
      if (locale === "es" && template === "research") assert.doesNotMatch(first, /sz="4800"/);
    }
  });
}

test("simultaneous requests keep their own language and never translate user text", async () => {
  const slides = [{ title: "设计提案", body: "Project Progress\n研究问题", notes: "下一步" }];
  const jobs = ["de-DE", "ja", "ko-KR", "pt_BR", "../../server", "zh"].map(async (locale) => {
    const data = await newPresentation({ locale, slides, template: "research" });
    assert.deepEqual(outline(data)[0].text, ["设计提案", "Project Progress", "研究问题"]);
    const archive = await JSZip.loadAsync(data);
    assert.match(await archive.file("ppt/notesSlides/notesSlide1.xml").async("string"), /下一步/);
    return (await archive.file("ppt/slideLayouts/slideLayout2.xml").async("string"))
      .match(/<p:cSld name="([^"]+)"/)?.[1];
  });
  const expected = await Promise.all(["de", "ja", "ko", "pt-BR", "en"].map(async (locale) =>
    (await import("../public/locale-" + locale + ".js")).default["标题幻灯片"],
  ));
  assert.deepEqual(await Promise.all(jobs), [...expected, "标题幻灯片"]);
});
