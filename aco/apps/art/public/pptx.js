// PresentationML + OPC, produced entirely in the browser. Images are already
// compressed PNGs. ZIP STORE lets us keep their Blobs without copying the deck.
const mime = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const mb = 1024 * 1024;
const utf8 = new TextEncoder();
const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  for (let bit = 0; bit < 8; bit++) i = (i >>> 1) ^ (i & 1 ? 0xedb88320 : 0);
  return i;
});

async function crc32(data) {
  let crc = 0xffffffff;
  const add = (bytes) => {
    for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
  };
  if (data instanceof Uint8Array) add(data);
  else
    for (let p = 0; p < data.size; p += mb) {
      add(new Uint8Array(await data.slice(p, p + mb).arrayBuffer()));
    }
  return (crc ^ 0xffffffff) >>> 0;
}

// ZIP integers are little-endian. Fixed timestamps avoid leaking local metadata.
function zipFields(...values) {
  const bytes = new Uint8Array(values.reduce((n, v) => n + (Array.isArray(v) ? 4 : 2), 0));
  const view = new DataView(bytes.buffer);
  let pos = 0;
  for (const v of values) {
    if (Array.isArray(v)) {
      view.setUint32(pos, v[0], true);
      pos += 4;
    } else {
      view.setUint16(pos, v, true);
      pos += 2;
    }
  }
  return bytes;
}

class PresentationZip {
  members = [];
  directory = [];
  length = 0;
  directoryLength = 0;
  xmlLength = 0;

  async add(path, body) {
    const name = utf8.encode(path);
    const xml = typeof body === "string";
    const data = xml ? utf8.encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + body) : body;
    const size = xml ? data.length : data.size;
    // Match the PAC Slides reader's package and XML budgets.
    if (xml && (size > 12 * mb || (this.xmlLength += size) > 48 * mb))
      throw Error("幻灯片中的文字或图层过多，请分批导出。");
    if (this.length + this.directoryLength + size + 2 * name.length + 98 > 96 * mb)
      throw Error("PPTX 大小超过 96 MB，请降低倍率或分批导出。");
    const crc = await crc32(data);
    const fields = [20, 0x0800, 0, 0, 33, [crc], [size], [size], name.length, 0];
    const header = zipFields([0x04034b50], ...fields);
    const record = zipFields([0x02014b50], 20, ...fields, 0, 0, 0, [0], [this.length]);
    this.members.push(header, name, data);
    this.directory.push(record, name);
    this.length += header.length + name.length + size;
    this.directoryLength += record.length + name.length;
  }

  finish() {
    const count = this.directory.length / 2;
    const end = zipFields([0x06054b50], 0, 0, count, count, [this.directoryLength], [this.length], 0);
    return new Blob([...this.members, ...this.directory, end], { type: mime });
  }
}

const office = "http://schemas.openxmlformats.org/officeDocument/2006";
const pkg = "http://schemas.openxmlformats.org/package/2006";
const drawing = "http://schemas.openxmlformats.org/drawingml/2006/main";
const namespaces = `xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="${drawing}" xmlns:r="${office}/relationships"`;
const mainType = "application/vnd.openxmlformats-officedocument.";
const xml = (value) =>
  String(value)
    .replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

function rels(parts) {
  const rows = parts.map(([kind, target], i) => {
    const ns = kind === "metadata/core-properties" ? pkg : office;
    return `<Relationship Id="rId${i + 1}" Type="${ns}/relationships/${kind}" Target="${target}"/>`;
  });
  return `<Relationships xmlns="${pkg}/relationships">${rows.join("")}</Relationships>`;
}

function contentTypes(slides) {
  const overrides = [
    ["docProps/core.xml", "application/vnd.openxmlformats-package.core-properties+xml"],
    ["docProps/app.xml", mainType + "extended-properties+xml"],
    ["ppt/presentation.xml", mime + ".main+xml"],
    ["ppt/theme/theme1.xml", mainType + "theme+xml"],
    ["ppt/slideMasters/slideMaster1.xml", mainType + "presentationml.slideMaster+xml"],
    ["ppt/slideLayouts/slideLayout1.xml", mainType + "presentationml.slideLayout+xml"],
    ...slides.map((_, i) => [`ppt/slides/slide${i + 1}.xml`, mainType + "presentationml.slide+xml"]),
  ];
  return `<Types xmlns="${pkg}/content-types">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Default Extension="xml" ContentType="application/xml"/>
    <Default Extension="png" ContentType="image/png"/>
    ${overrides.map(([path, type]) => `<Override PartName="/${path}" ContentType="${type}"/>`).join("")}
  </Types>`;
}

function theme() {
  const colors = {
    dk1: "161619",
    lt1: "FFFFFF",
    dk2: "343438",
    lt2: "F5F5F6",
    accent1: "3769EA",
    accent2: "39897E",
    accent3: "F9A14B",
    accent4: "9074DC",
    accent5: "DA6363",
    accent6: "7F9C43",
    hlink: "3769EA",
    folHlink: "7655AC",
  };
  const fonts = '<a:latin typeface="Arial"/><a:ea typeface="Microsoft YaHei"/><a:cs typeface="Arial"/>';
  const fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  const lines = [6350, 12700, 19050].map((w) => `<a:ln w="${w}">${fill}<a:prstDash val="solid"/></a:ln>`);
  const effect = "<a:effectStyle><a:effectLst/></a:effectStyle>";
  return `<a:theme xmlns:a="${drawing}" name="PAC Art"><a:themeElements>
    <a:clrScheme name="PAC Art">${Object.entries(colors)
      .map(([key, color]) => `<a:${key}><a:srgbClr val="${color}"/></a:${key}>`)
      .join("")}</a:clrScheme>
    <a:fontScheme name="PAC Art"><a:majorFont>${fonts}</a:majorFont><a:minorFont>${fonts}</a:minorFont></a:fontScheme>
    <a:fmtScheme name="PAC Art">
      <a:fillStyleLst>${fill.repeat(3)}</a:fillStyleLst><a:lnStyleLst>${lines.join("")}</a:lnStyleLst>
      <a:effectStyleLst>${effect.repeat(3)}</a:effectStyleLst><a:bgFillStyleLst>${fill.repeat(3)}</a:bgFillStyleLst>
    </a:fmtScheme></a:themeElements></a:theme>`;
}

const tree = (shapes = "") => `<p:spTree>
  <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
  <p:grpSpPr/>${shapes}</p:spTree>`;
const mapOverride = "<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>";

async function presentation(zip, slides, size, title) {
  await zip.add("[Content_Types].xml", contentTypes(slides));
  await zip.add(
    "_rels/.rels",
    rels([
      ["officeDocument", "ppt/presentation.xml"],
      ["metadata/core-properties", "docProps/core.xml"],
      ["extended-properties", "docProps/app.xml"],
    ]),
  );
  await zip.add(
    "docProps/core.xml",
    `<cp:coreProperties xmlns:cp="${pkg}/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">
      <dc:title>${xml(title)}</dc:title><dc:creator>PAC Art</dc:creator></cp:coreProperties>`,
  );
  await zip.add(
    "docProps/app.xml",
    `<Properties xmlns="${office}/extended-properties"><Application>PAC Art</Application><Slides>${slides.length}</Slides></Properties>`,
  );
  const slideIds = slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 2}"/>`);
  await zip.add(
    "ppt/presentation.xml",
    `<p:presentation ${namespaces}>
    <p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>
    <p:sldIdLst>${slideIds.join("")}</p:sldIdLst>
    <p:sldSz cx="${size.w}" cy="${size.h}" type="custom"/><p:notesSz cx="6858000" cy="9144000"/>
  </p:presentation>`,
  );
  await zip.add(
    "ppt/_rels/presentation.xml.rels",
    rels([
      ["slideMaster", "slideMasters/slideMaster1.xml"],
      ...slides.map((_, i) => ["slide", `slides/slide${i + 1}.xml`]),
    ]),
  );
  await zip.add(
    "ppt/slideMasters/slideMaster1.xml",
    `<p:sldMaster ${namespaces}>
    <p:cSld name="PAC Art">${tree()}</p:cSld>
    <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3"
      accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
    <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>
    <p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles>
  </p:sldMaster>`,
  );
  await zip.add(
    "ppt/slideMasters/_rels/slideMaster1.xml.rels",
    rels([
      ["slideLayout", "../slideLayouts/slideLayout1.xml"],
      ["theme", "../theme/theme1.xml"],
    ]),
  );
  await zip.add(
    "ppt/slideLayouts/slideLayout1.xml",
    `<p:sldLayout ${namespaces} type="blank" preserve="1">
    <p:cSld name="空白">${tree()}</p:cSld>${mapOverride}</p:sldLayout>`,
  );
  await zip.add(
    "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
    rels([["slideMaster", "../slideMasters/slideMaster1.xml"]]),
  );
  await zip.add("ppt/theme/theme1.xml", theme());
}

// One deck has one page size. Start with PowerPoint's 13 1/3 inch long side,
// keep both edges between 1 and 56 inches, and fit other pages without warping.
function pageSize({ w, h }) {
  const factor = Math.min(
    51206400 / Math.max(w, h),
    Math.max(12192000 / Math.max(w, h), 914400 / Math.min(w, h)),
  );
  return {
    w: Math.max(914400, Math.round(w * factor)),
    h: Math.max(914400, Math.round(h * factor)),
  };
}

function projection(area, size) {
  const unit = Math.min(size.w / area.w, size.h / area.h);
  return {
    unit,
    x: (v) => Math.round((size.w - area.w * unit) / 2 + (v - area.x) * unit),
    y: (v) => Math.round((size.h - area.h * unit) / 2 + (v - area.y) * unit),
  };
}

function shape(node, view) {
  const x = view.x(node.x),
    y = view.y(node.y);
  const w = Math.max(1, view.x(node.x + node.w) - x),
    h = Math.max(1, view.y(node.y + node.h) - y);
  const angle = Math.round((node.angle || 0) * 60000);
  const attrs =
    (angle ? ` rot="${angle}"` : "") + (node.flipX ? ' flipH="1"' : "") + (node.flipY ? ' flipV="1"' : "");
  return `<a:xfrm${attrs}><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm>
    <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>`;
}

function pictureShape(id, rel, box, view) {
  return `<p:pic>
    <p:nvPicPr><p:cNvPr id="${id}" name="图像 ${id - 1}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>
    <p:blipFill><a:blip r:embed="rId${rel}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
    <p:spPr>${shape(box, view)}</p:spPr>
  </p:pic>`;
}

function solid(color, opacity = 1) {
  const alpha = opacity < 1 ? `<a:alpha val="${Math.round(opacity * 100000)}"/>` : "";
  return `<a:solidFill><a:srgbClr val="${color.slice(1).toUpperCase()}">${alpha}</a:srgbClr></a:solidFill>`;
}

// Office does not have a per-slide clip path for text boxes. Flatten text
// crossing an artboard edge so hidden text does not leak onto another page.
function textSize(node, area, view) {
  const rad = ((node.angle || 0) * Math.PI) / 180;
  const cos = Math.abs(Math.cos(rad)),
    sin = Math.abs(Math.sin(rad));
  const dx = (cos * node.w + sin * node.h) / 2,
    dy = (sin * node.w + cos * node.h) / 2;
  const x = node.x + node.w / 2 - area.x,
    y = node.y + node.h / 2 - area.y;
  if (x - dx < -1e-6 || x + dx > area.w + 1e-6 || y - dy < -1e-6 || y + dy > area.h + 1e-6) return 0;
  // DrawingML font sizes are hundredths of a point, or 127 EMUs each.
  const sz = Math.round(((node.fontSize ?? 48) * view.unit) / 127);
  return sz >= 100 && sz <= 400000 ? sz : 0;
}

// The canvas wraps at the next character. Office otherwise moves entire words
// and can put the last syllable of a heading on a different line.
async function lineBreaker(nodes) {
  if (!globalThis.document?.createElement || !nodes.some((n) => n.kind === "text" && !n.hidden)) return;
  const { paragraphRows, textFont } = await import("./textLayout.js");
  const { prepareTypeFaces } = await import("./typeFace.js");
  await prepareTypeFaces(nodes);
  const surface = document.createElement("canvas");
  surface.width = surface.height = 1;
  const ctx = surface.getContext("2d");
  if (!ctx?.measureText) return;
  let total = 0;
  return (node, paragraph, latin, eastAsian, size) => {
    const pixels = node.fontSize ?? 48;
    const prefix = (node.italic ? "italic " : "") + (node.bold ? "700 " : "400 ") + pixels + "px ";
    ctx.font = textFont(node);
    const lines = paragraphRows(ctx, paragraph, node.w);
    total += lines.length;
    if (total > 8000) throw Error("文字换行过多，请加宽文本框或导出普通 PPTX。");
    // Small tracking corrections account for different browser and Office
    // font metrics. Avoid stretching glyphs or embedding local font binaries.
    const widths = lines.map((text) => ctx.measureText(text).width);
    if (!node.typeFace) ctx.font = prefix + `"${latin}", "${eastAsian}", "PingFang SC", sans-serif`;
    return lines.map((text, i) => {
      const gaps = [...text].length - 1;
      const delta = widths[i] - ctx.measureText(text).width;
      const tracking = gaps > 0 ? (delta / pixels / gaps) * size : 0;
      const max = Math.min(size * 0.08, 4000);
      return { text, spacing: Math.round(Math.max(-max, Math.min(max, tracking))) };
    });
  };
}

function textShape(id, node, view, size, wrap) {
  const name = xml(node.name || `文字 ${id - 1}`);
  const align = node.align === "center" ? "ctr" : node.align === "right" ? "r" : "l";
  const latin =
    node.typeFace?.name ||
    { serif: "Georgia", mono: "Consolas", times: "Times New Roman" }[node.font] ||
    "Arial";
  const eastAsian = ["serif", "times", "song"].includes(node.font)
    ? "SimSun"
    : node.font === "kai"
      ? "KaiTi"
      : node.font === "pingfang"
        ? "PingFang SC"
        : "Microsoft YaHei";
  const lang = /\p{Script=Han}/u.test(node.text) ? "zh-CN" : "en-US";
  const font = `lang="${lang}" sz="${size}" b="${node.bold ? 1 : 0}" i="${node.italic ? 1 : 0}"`;
  const style = `${solid(node.color || "#161619", node.opacity)}<a:latin typeface="${xml(latin)}"/><a:ea typeface="${eastAsian}"/><a:cs typeface="Arial"/>`;
  const settings = `<a:pPr algn="${align}" marL="0" marR="0" indent="0">
    <a:lnSpc><a:spcPts val="${Math.round(size * 1.25)}"/></a:lnSpc>
    <a:spcBef><a:spcPts val="0"/></a:spcBef><a:spcAft><a:spcPts val="0"/></a:spcAft><a:buNone/>
  </a:pPr>`;
  const paragraphs = node.text.split(/\r\n?|\n/).map((text) => {
    const lines = wrap ? wrap(node, text, latin, eastAsian, size) : [{ text }];
    const runs = lines.map(
      ({ text, spacing }) =>
        `<a:r><a:rPr ${font}${spacing ? ` spc="${spacing}"` : ""}>${style}</a:rPr><a:t>${xml(text)}</a:t></a:r>`,
    );
    return `<a:p>${settings}${runs.join("<a:br/>")}<a:endParaRPr ${font}/></a:p>`;
  });
  return `<p:sp>
    <p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
    <p:spPr>${shape(node, view)}<a:noFill/><a:ln><a:noFill/></a:ln></p:spPr>
    <p:txBody><a:bodyPr wrap="${wrap ? "none" : "square"}" vertOverflow="clip" horzOverflow="clip" lIns="0" tIns="0" rIns="0" bIns="0" anchor="t"><a:noAutofit/></a:bodyPr>
    <a:lstStyle/>${paragraphs.join("")}</p:txBody>
  </p:sp>`;
}

function clippedBox(rect, area, scale) {
  const x = Math.max(0, Math.floor((rect.x - area.x) * scale) / scale);
  const y = Math.max(0, Math.floor((rect.y - area.y) * scale) / scale);
  const right = Math.min(area.w, Math.ceil((rect.x + rect.w - area.x) * scale) / scale);
  const bottom = Math.min(area.h, Math.ceil((rect.y + rect.h - area.y) * scale) / scale);
  if (right <= x || bottom <= y) return null;
  return { x: area.x + x, y: area.y + y, w: right - x, h: bottom - y };
}

async function writeSlide(zip, slide, index, size, { editable, scale, background }) {
  const { nodes, area } = slide;
  const view = projection(area, size);
  const wrap = editable && (await lineBreaker(nodes));
  const links = [["slideLayout", "../slideLayouts/slideLayout1.xml"]];
  const shapes = [];
  const batch = [];

  // Consecutive non-text layers share one transparent bitmap. Start the next
  // bitmap above the text, retaining z-order even when a photo obscures a word.
  async function drawBatch() {
    if (!batch.length) return;
    const { bounds, raster, toBlob } = await import("./render.js");
    const layers = batch.splice(0);
    const box = editable ? clippedBox(bounds(layers), area, scale) : area;
    if (!box) return;
    const canvas = await raster(layers, {
      area: box,
      scale,
      background: editable ? undefined : background,
    });
    const filename = `slide${index}-image${links.length}.png`;
    let png;
    try {
      png = await toBlob(canvas, "image/png");
    } finally {
      canvas.width = canvas.height = 0;
    }
    await zip.add("ppt/media/" + filename, png);
    links.push(["image", "../media/" + filename]);
    shapes.push(pictureShape(shapes.length + 2, links.length, box, view));
  }

  for (const node of nodes) {
    if (node.hidden || node.opacity === 0) continue;
    const sz = editable && node.kind === "text" && textSize(node, area, view);
    if (sz) {
      await drawBatch();
      shapes.push(textShape(shapes.length + 2, node, view, sz, wrap));
    } else batch.push(node);
  }
  await drawBatch();
  const name = xml(slide.title || `第 ${index} 页`);
  await zip.add(
    `ppt/slides/slide${index}.xml`,
    `<p:sld ${namespaces}>
    <p:cSld name="${name}"><p:bg><p:bgPr>${solid(background)}<a:effectLst/></p:bgPr></p:bg>
    ${tree(shapes.join(""))}</p:cSld>${mapOverride}</p:sld>`,
  );
  await zip.add(`ppt/slides/_rels/slide${index}.xml.rels`, rels(links));
}

function validate(slides, scale) {
  if (!Array.isArray(slides) || !slides.length || slides.length > 100)
    throw Error("请选择 1 到 100 页导出 PPTX。");
  if (!Number.isFinite(scale) || scale <= 0) throw Error("请选择有效的导出倍率。");
  let count = 0;
  for (const [i, slide] of slides.entries()) {
    const { area, nodes } = slide || {};
    const label = `第 ${i + 1} 页`;
    if (!area || ![area.x, area.y, area.w, area.h].every(Number.isFinite) || area.w <= 0 || area.h <= 0)
      throw Error(label + "的画板范围无效。");
    const w = Math.ceil(area.w * scale),
      h = Math.ceil(area.h * scale);
    if (Math.max(w, h) > 16384 || w * h > 32_000_000) throw Error(label + "的导出尺寸过大，请降低倍率。");
    // An exported page may also have a synthetic background below its 600 layers.
    if (!Array.isArray(nodes) || nodes.length > 601 || (count += nodes.length) > 20000)
      throw Error(label + "的图层数量无效或过多，请分批导出。");
    let lines = 0;
    for (const n of nodes) {
      if (
        !n ||
        ![n.x, n.y, n.w, n.h, n.angle ?? 0, n.opacity ?? 1].every(Number.isFinite) ||
        n.w <= 0 ||
        n.h <= 0 ||
        n.opacity < 0 ||
        n.opacity > 1
      )
        throw Error(label + "的图层位置或尺寸无效。");
      if (
        n.kind === "text" &&
        (typeof n.text !== "string" ||
          n.text.length > 8000 ||
          !Number.isFinite(n.fontSize ?? 48) ||
          (n.fontSize ?? 48) <= 0 ||
          (n.color && !/^#[0-9a-f]{6}$/i.test(n.color)))
      )
        throw Error(label + "的文字内容或样式无效。");
      if (n.kind === "text" && (lines += n.text.split(/\r\n?|\n/).length) > 8000)
        throw Error(label + "的文字行数过多，请拆分页面。");
    }
  }
}

export async function slidesPptx(
  slides,
  { editable = false, title = "PAC Art", scale = 1, background = "auto" } = {},
) {
  validate(slides, scale);
  if (!background || background === "auto" || background === "transparent") background = "#ffffff";
  if (typeof background !== "string" || !/^#[\da-f]{6}$/i.test(background))
    throw Error("请使用有效的背景色。");
  const zip = new PresentationZip();
  const size = pageSize(slides[0].area);
  await presentation(zip, slides, size, title);
  for (const [i, slide] of slides.entries()) {
    try {
      await writeSlide(zip, slide, i + 1, size, { editable, scale, background });
    } catch (error) {
      throw Error(`第 ${i + 1} 页导出失败。${error.message}`, { cause: error });
    }
  }
  return zip.finish();
}
