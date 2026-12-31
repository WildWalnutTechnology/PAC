import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import JSZip from "jszip";

const layoutTypes = {
  DEFAULT: ["blank", "空白"],
  PAC_COVER: ["title", "标题幻灯片"],
  PAC_CONTENT: ["obj", "标题和内容"],
  PAC_SECTION: ["secHead", "节标题"],
  PAC_TWO: ["twoObj", "两栏内容"],
  PAC_COMPARE: ["twoTxTwoObj", "比较"],
  PAC_HEADING: ["titleOnly", "仅标题"],
  PAC_CAPTION: ["objTx", "内容与标题"],
  PAC_PICTURE: ["picTx", "图片与标题"],
};

// PptxGenJS generates custom layouts. Give the standard layouts their actual
// PresentationML types so both PowerPoint and the editor can apply them by kind.
export async function standardLayoutTypes(input, ui) {
  const archive = await JSZip.loadAsync(input);
  const files = archive.file(/^ppt\/slideLayouts\/slideLayout\d+\.xml$/);
  for (const file of files) {
    const document = new DOMParser().parseFromString(await file.async("string"), "application/xml");
    const slide = document.getElementsByTagNameNS("*", "cSld")[0];
    const entry = layoutTypes[slide.getAttribute("name")];
    if (!entry) continue;
    document.documentElement.setAttribute("type", entry[0]);
    slide.setAttribute("name", ui(entry[1]));
    if (entry[0] === "title") {
      const placeholders = slide.getElementsByTagNameNS("*", "ph");
      if (placeholders.length >= 2) {
        const subtitle = placeholders[1];
        subtitle.setAttribute("type", "subTitle");
        // PptxGenJS omits the subtype on the slide as well. Without it the
        // editor shows the generic body hint in the subtitle field.
        const cover = archive.file("ppt/slides/slide1.xml");
        const page = new DOMParser().parseFromString(await cover.async("string"), "application/xml");
        for (const ph of page.getElementsByTagNameNS("*", "ph")) {
          if (ph.getAttribute("idx") === subtitle.getAttribute("idx")) ph.setAttribute("type", "subTitle");
        }
        archive.file(cover.name, new XMLSerializer().serializeToString(page));
      }
    }
    archive.file(file.name, new XMLSerializer().serializeToString(document));
  }
  return archive.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

export function standardLayouts(deck, placeholder) {
  const ink = "24262C";
  const heading = () => placeholder("heading", "title", 0.85, 0.68, 11.6, 0.95, 36, ink);
  const block = (name, type, x, y, w, h, size) => placeholder(name, type, x, y, w, h, size, ink);
  // An object placeholder is written without a type attribute (the OOXML default).
  const body = (name, x, y, w, h) => block(name, "obj", x, y, w, h, 23);
  const define = (title, objects) =>
    deck.defineSlideMaster({ title, background: { color: "FFFFFF" }, objects });
  define("PAC_CONTENT", [heading(), body("body", 0.88, 2.05, 11.35, 4.3)]);
  define("PAC_SECTION", [
    block("heading", "title", 0.9, 2.1, 11.3, 1.3, 44),
    block("sub", "body", 0.94, 3.85, 11, 1.3, 23),
  ]);
  define("PAC_TWO", [
    heading(),
    body("left", 0.9, 2, 5.52, 4.5),
    body("right", 6.88, 2, 5.52, 4.5),
  ]);
  define("PAC_COMPARE", [
    heading(),
    block("labelLeft", "body", 0.9, 1.9, 5.52, 0.6, 24),
    body("left", 0.9, 2.68, 5.52, 3.95),
    block("labelRight", "body", 6.88, 1.9, 5.52, 0.6, 24),
    body("right", 6.88, 2.68, 5.52, 3.95),
  ]);
  define("PAC_HEADING", [heading()]);
  const caption = (picture) => [
    block("heading", "title", 0.9, 1.2, 3.55, 1.7, 32),
    picture
      ? block("picture", "pic", 4.9, 0.85, 7.55, 5.8, 22)
      : body("content", 4.9, 0.85, 7.55, 5.8),
    block("caption", "body", 0.92, 3.1, 3.48, 3.28, 20),
  ];
  define("PAC_CAPTION", caption(false));
  define("PAC_PICTURE", caption(true));
}
