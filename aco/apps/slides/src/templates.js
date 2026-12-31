import pptxgen from "pptxgenjs";
import { loadAppLocale } from "@t3tools/pac-app-sdk/locale";
import { standardLayouts, standardLayoutTypes } from "./layouts.js";
import { failure } from "./library.js";

const palettes = {
  blank: { title: "空白演示文稿", paper: "FFFFFF", ink: "202329", accent: "4471AE" },
  proposal: {
    title: "设计提案",
    paper: "162A4C",
    ink: "F3F2E9",
    accent: "B7E795",
    pages: [
      ["设计提案", "项目名称与提案人"],
      ["设计方向", "需要解决的问题\n设计目标\n评审要点"],
      ["下一步", "原型制作\n使用测试\n交付安排"],
    ],
  },
  progress: {
    title: "项目进展",
    paper: "F9EDE1",
    ink: "472F29",
    accent: "D8603B",
    pages: [
      ["项目进展", "项目名称与汇报日期"],
      ["本期进展", "已完成的工作\n正在推进的工作\n需要协调的事项"],
      ["下期安排", "优先事项\n负责人\n完成时间"],
    ],
  },
  research: {
    title: "研究简报",
    paper: "E9EDDC",
    ink: "193F37",
    accent: "789A66",
    pages: [
      ["研究简报", "研究主题与作者"],
      ["研究问题", "研究对象\n方法与样本\n观察维度"],
      ["研究发现", "主要观察\n证据与解释\n待验证的问题"],
    ],
  },
};

// Resolve each creation request independently. Existing files and text supplied
// by the caller never go through the template dictionary.
export function presentationLocale(locale = "zh") {
  return loadAppLocale((code) => import(`../public/locale-${code}.js`), locale);
}

export async function newPresentation({ template = "blank", title, slides, locale } = {}, language) {
  if (!Object.hasOwn(palettes, template)) throw failure(400, "找不到这个模板。");
  const theme = palettes[template];
  if (
    slides !== undefined &&
    (!Array.isArray(slides) ||
      slides.length === 0 ||
      slides.length > 100 ||
      slides.some(
        (slide) =>
          !slide ||
          typeof slide.title !== "string" ||
          typeof (slide.body ?? "") !== "string" ||
          typeof (slide.notes ?? "") !== "string",
      ))
  ) {
    throw failure(400, "请提供 1 到 100 张幻灯片的标题和正文。");
  }
  const { ui, uiLocale } = language ?? (await presentationLocale(locale));
  const region = new Intl.Locale(uiLocale).maximize();
  const lang = region.language + "-" + region.region;
  const font = uiLocale === "ko" ? "NanumGothic" : uiLocale === "ja" ? "BIZ UDPGothic" : "Noto Sans SC";
  const deck = new pptxgen();
  deck.layout = "LAYOUT_WIDE";
  deck.title = title || ui(theme.title);
  deck.author = "PAC";
  deck.theme = { headFontFace: font, bodyFontFace: font, lang };
  const text = {
    lang,
    fontFace: font,
    margin: 0,
    breakLine: false,
    color: theme.ink,
    valign: "mid",
    align: "left",
  };
  const placeholder = (name, type, x, y, w, h, size, color = theme.ink) => ({
    placeholder: {
      options: { name, type, x, y, w, h, ...text, color, fontSize: size, bold: type === "title" },
      text: "",
    },
  });
  // The cover has 7.1 inches before the artwork. PptxGenJS takes the font
  // size from the master, even if a different size is supplied to addText.
  const coverSize = slides || template === "blank"
    ? 48
    : Math.min(48, Math.floor((7.1 * 72) / (0.63 * ui(theme.title).length)));
  deck.defineSlideMaster({
    title: "PAC_COVER",
    background: { color: theme.paper },
    objects: [
      placeholder("title", "title", 0.85, 2.35, 8.55, 1.1, coverSize),
      placeholder("subtitle", "subTitle", 0.9, 3.78, 7.1, 0.65, 20),
    ],
  });
  standardLayouts(deck, placeholder);
  if (template === "blank" && !slides) {
    deck.addSlide({ masterName: "PAC_COVER" });
  } else {
    const pages = slides || theme.pages.map(([heading, body]) => ({
      title: ui(heading),
      body: body.split("\n").map((line) => ui(line)).join("\n"),
    }));
    pages.forEach((page, index) => {
      const cover = index === 0;
      const slide = deck.addSlide({ masterName: cover ? "PAC_COVER" : "PAC_CONTENT" });
      if (cover && template !== "blank") {
        if (template === "proposal") {
          for (let n = 0; n < 5; n++)
            slide.addShape(deck.ShapeType.parallelogram, {
              x: 8.1 + n * 0.62,
              y: 1.02 + n * 0.38,
              w: 1.78,
              h: 4.2,
              fill: { color: n % 2 ? "79A791" : theme.accent },
              line: { transparency: 100 },
              rotate: 348,
            });
        } else if (template === "research") {
          for (let n = 0; n < 5; n++)
            slide.addShape(deck.ShapeType.ellipse, {
              x: 8.12 + n * 0.35,
              y: 1.05 + n * 0.36,
              w: 4.72 - n * 0.65,
              h: 4.72 - n * 0.65,
              line: { color: theme.ink, width: 2 },
              fill: { color: theme.paper, transparency: 100 },
            });
        } else {
          for (let n = 0; n < 4; n++)
            slide.addShape(deck.ShapeType.rect, {
              x: 8.04 + n * 1.12,
              y: 4.05 - n * 0.81,
              w: 0.94,
              h: 2.72 + n * 0.81,
              fill: { color: ["E9C4AB", "E4A680", "DF815A", theme.accent][n] },
              line: { transparency: 100 },
            });
        }
      }
      const color = cover ? theme.ink : "24262C";
      slide.addText(page.title, {
        placeholder: cover ? "title" : "heading",
        lang, color, bold: true,
      });
      if (page.body)
        slide.addText(page.body, {
          placeholder: cover ? "subtitle" : "body",
          lang,
          color,
          valign: cover ? "mid" : "top",
          paraSpaceAfter: cover ? 0 : 16,
        });
      if (page.notes) slide.addNotes(page.notes);
    });
  }
  return standardLayoutTypes(await deck.write({ outputType: "nodebuffer" }), ui);
}
