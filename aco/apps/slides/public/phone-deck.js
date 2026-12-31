import { ui } from "./i18n.js";
// Use the same locally bundled codec as the canvas. Only touched OOXML parts are serialized.
import { unzipSync, zipSync, strFromU8, strToU8 } from "./engine/pac-zip.js";
import { el } from "./phone.js";
import { writeId } from "./binary.js";

const p = "http://schemas.openxmlformats.org/presentationml/2006/main";
const a = "http://schemas.openxmlformats.org/drawingml/2006/main";
const r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const c = "http://schemas.openxmlformats.org/drawingml/2006/chart";
const relNS = "http://schemas.openxmlformats.org/package/2006/relationships";
const all = (root, tag) => Array.from(root?.getElementsByTagNameNS("*", tag) || []);
const one = (root, tag) => root?.getElementsByTagNameNS("*", tag)[0];
const child = (root, tag) => Array.from(root?.children || []).find((n) => n.localName === tag);
const attr = (root, name) => root?.getAttribute(name) || "";
const num = (node, name) => Number(attr(node, name)) || 0;
const hex = (node) => {
  const value = attr(one(node, "srgbClr"), "val");
  return /^[\da-f]{6}$/i.test(value) ? "#" + value : "";
};
const paragraphs = (node) =>
  all(node, "p").filter(
    (n) =>
      n.namespaceURI?.endsWith("drawingml/2006/main") || n.namespaceURI?.endsWith("drawingml/main"),
  );
const words = (node) =>
  all(node, "t")
    .map((t) => t.textContent)
    .join("");
const spacer =
  '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>';
const types = "[Content_Types].xml",
  main = "ppt/presentation.xml";
const unsupported = () => Error(ui("这份文稿需要使用完整画布编辑。"));
const esc = (value) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
function xml(content) {
  if (!content || /<!DOCTYPE/i.test(content)) throw unsupported();
  const doc = new DOMParser().parseFromString(content, "application/xml");
  if (one(doc, "parsererror")) throw unsupported();
  return doc;
}
const piece = (text) =>
  xml(`<p:root xmlns:p="${p}" xmlns:a="${a}" xmlns:r="${r}" xmlns:c="${c}">${text}</p:root>`)
    .documentElement.firstElementChild;
const relFile = (path) => path.replace(/([^/]+)$/, "_rels/$1.rels");
function target(path, node) {
  if (!node || attr(node, "TargetMode") === "External") return null;
  const value = attr(node, "Target");
  if (!value || /^[a-z][\w+.-]*:|^\/\//i.test(value)) return null;
  const absolute = new URL(value, "https://ppt.invalid/" + path);
  return absolute.origin === "https://ppt.invalid" && absolute.pathname.startsWith("/ppt/")
    ? absolute.pathname.slice(1)
    : null;
}
function unpack(bytes, keep) {
  let count = 0,
    size = 0;
  return unzipSync(new Uint8Array(bytes), {
    filter: (entry) => {
      if (
        ++count > 30000 ||
        entry.name
          .split("/")
          .some((part) => ["..", "__proto__", "constructor", "prototype"].includes(part))
      )
        throw unsupported();
      if (!keep(entry.name)) return false;
      size += entry.originalSize;
      if (size > 72 * 1024 * 1024 || entry.originalSize > 24 * 1024 * 1024) throw unsupported();
      return true;
    },
  });
}
const relsByKind = (doc, type) =>
  all(doc, "Relationship").filter((n) => attr(n, "Type").endsWith("/" + type));
const noteBody = (doc) => all(doc, "sp").find((sp) => attr(one(sp, "ph"), "type") === "body");
const fresh = (existing, prefix, suffix = "") => {
  let n = 1;
  while (existing.has(prefix + n + suffix)) n++;
  return prefix + n + suffix;
};

export function readDeck(bytes) {
  const parts = unpack(
    bytes,
    (path) =>
      path === types ||
      path === main ||
      /^ppt\/(?:_rels|slides|slideLayouts|notesSlides|charts)\/.*\.(?:xml|rels)$/.test(path),
  );
  const docs = new Map();
  const dirty = new Set();
  const get = (path) => {
    if (!path) return null;
    if (!docs.has(path) && parts[path]) docs.set(path, xml(strFromU8(parts[path])));
    return docs.get(path) || null;
  };
  const put = (path, doc) => {
    docs.set(path, doc);
    dirty.add(path);
  };
  const root = get(main);
  const refs = (path) => get(relFile(path));
  const link = (path, kind) => target(path, relsByKind(refs(path), kind)[0]);
  const byId = (path, id) =>
    target(
      path,
      all(refs(path), "Relationship").find((n) => attr(n, "Id") === id),
    );
  const ids = one(root, "sldIdLst")?.children;
  const paths = Array.from(ids || [], (node) => byId(main, node.getAttributeNS(r, "id")));
  if (!paths.length || paths.length > 10000 || paths.some((path) => !path)) throw unsupported();
  const size = one(root, "sldSz");
  const width = num(size, "cx") || 12192000,
    height = num(size, "cy") || 6858000;
  const layouts = Object.keys(parts)
    .filter((key) => /^ppt\/slideLayouts\/slideLayout\d+\.xml$/.test(key))
    .map((path) => {
      const doc = get(path);
      return {
        path,
        name: attr(one(doc, "cSld"), "name"),
        type: attr(doc.documentElement, "type") || "cust",
      };
    });
  const seen = new Map();
  function view(index) {
    if (seen.has(index)) return seen.get(index);
    const path = paths[index],
      doc = get(path);
    if (!doc) return null;
    const layout = link(path, "slideLayout"),
      master = get(layout);
    const color = hex(one(doc, "bg")) || hex(one(master, "bg")) || "#ffffff";
    const note = link(path, "notesSlide");
    const notes = paragraphs(noteBody(get(note)))
      .map(words)
      .join("\n");
    const fields = paragraphs(doc);
    let complex = !!(
      one(doc, "grpSp") ||
      one(doc, "pic") ||
      one(doc, "graphicFrame") ||
      one(doc, "bgRef")
    );
    const objects = [];
    for (const shape of one(doc, "spTree")?.children || []) {
      if (!["sp", "graphicFrame", "pic"].includes(shape.localName)) continue;
      const id = attr(one(shape, "cNvPr"), "id");
      const ph = one(shape, "ph");
      const fallback =
        ph && all(master, "sp").find((n) => attr(one(n, "ph"), "idx") === attr(ph, "idx"));
      const transform = one(shape, "xfrm") || one(fallback, "xfrm");
      if (!transform) {
        complex = true;
        continue;
      }
      const off = one(transform, "off"),
        ext = one(transform, "ext");
      const x = (100 * num(off, "x")) / width,
        y = (100 * num(off, "y")) / height;
      const w = (100 * num(ext, "cx")) / width,
        h = (100 * num(ext, "cy")) / height;
      if (!(w > 0 && h > 0 && w < 500 && h < 500)) continue;
      const text = paragraphs(shape);
      const lines = text.map(words);
      const run = one(shape, "rPr") || one(shape, "defRPr") || one(fallback, "rPr");
      const fontSize = ((num(run, "sz") || 2000) * 12700) / width;
      const fill = child(one(shape, "spPr"), "solidFill");
      const line = one(shape, "ln");
      const element = attr(one(shape, "prstGeom"), "prst");
      const field = text.length ? fields.indexOf(text[0]) : -1;
      const data = {
        shape,
        id,
        field,
        rect: { left: x + "%", top: y + "%", width: w + "%", height: h + "%" },
      };
      data.draw = () => {
        const box = el("span", "ppt-object");
        Object.assign(box.style, data.rect, {
          transform: "rotate(" + num(transform, "rot") / 60000 + "deg)",
          fontSize: fontSize + "cqw",
          fontWeight: attr(run, "b") === "1" ? 650 : 400,
          color: hex(run) || "#202228",
          whiteSpace: "pre-wrap",
          justifyContent: attr(one(shape, "bodyPr"), "anchor") === "ctr" ? "center" : "flex-start",
          textAlign: attr(one(shape, "pPr"), "algn") === "ctr" ? "center" : "start",
        });
        if (fill && attr(one(fill, "alpha"), "val") !== "0") box.style.backgroundColor = hex(fill);
        if (line && hex(line) && attr(one(line, "alpha"), "val") !== "0")
          box.style.border = "max(.5px,.2cqw) solid " + hex(line);
        if (element === "ellipse") box.style.borderRadius = "50%";
        if (element === "parallelogram")
          box.style.clipPath = "polygon(24% 0,100% 0,76% 100%,0 100%)";
        if (element === "roundRect") box.style.borderRadius = "2cqw";
        if (one(shape, "tbl")) {
          const grid = el("span", "ppt-table");
          for (const row of all(shape, "tr")) {
            const tr = el("span");
            for (const cell of all(row, "tc")) tr.append(el("span", "", words(cell)));
            grid.append(tr);
          }
          box.append(grid);
        } else if (one(shape, "chart")) {
          const source = get(byId(path, one(shape, "chart").getAttributeNS(r, "id")));
          const values = all(one(source, "val"), "v")
            .slice(0, 100)
            .map((n) => Number(n.textContent) || 0);
          const bars = el("span", "ppt-bars");
          for (const value of values) {
            const bar = el("span");
            bar.style.height = (Math.abs(value) * 100) / Math.max(1, ...values.map(Math.abs)) + "%";
            bars.append(bar);
          }
          box.append(bars);
        } else if (one(shape, "blip")) {
          const src = byId(path, one(shape, "blip").getAttributeNS(r, "embed"));
          if (src && /\.(png|jpe?g)$/i.test(src)) {
            const data = unpack(bytes, (key) => key === src)[src];
            if (data) {
              const img = el("img");
              img.alt = "";
              img.src = URL.createObjectURL(
                new Blob([data], { type: /\.png$/i.test(src) ? "image/png" : "image/jpeg" }),
              );
              img.onload = img.onerror = () => URL.revokeObjectURL(img.src);
              box.append(img);
            }
          }
        } else box.textContent = lines.join("\n");
        return box;
      };
      objects.push(data);
    }
    const model = {
      layout,
      notes,
      objects,
      complex,
      settings(group, id) {
        if (group === "transition") {
          const node = child(doc.documentElement, "transition");
          if (!node) return null;
          const type = node.firstElementChild?.localName;
          return {
            effect: { fade: "fade", push: "rise", wipe: "fly" }[type] || "none",
            duration:
              Number(
                node.getAttributeNS(
                  "http://schemas.microsoft.com/office/powerpoint/2010/main",
                  "dur",
                ),
              ) / 1000 || 0.5,
            delay: num(node, "advTm") / 1000,
          };
        }
        const timeline = child(doc.documentElement, "timing");
        const preset = all(timeline, "cTn").find(
          (n) => attr(n, "presetClass") === group && attr(one(n, "spTgt"), "spid") === id,
        );
        if (!preset) return null;
        const move = attr(one(preset, "animMotion"), "path");
        const rotation = num(one(preset, "animRot"), "by");
        return {
          effect: rotation
            ? rotation < 0
              ? "fly"
              : rotation === 5400000
                ? "rise"
                : "fade"
            : move
              ? /(?:-1 1|1 -1)/.test(move)
                ? "fly"
                : "rise"
              : "fade",
          duration: num(one(preset, "cTn"), "dur") / 1000 || 0.5,
          delay: num(one(preset, "cond"), "delay") / 1000 || 0,
          start: attr(preset, "nodeType") || "clickEffect",
        };
      },
      art() {
        const out = el("span", "ppt-art");
        out.style.backgroundColor = color;
        out.style.aspectRatio = width + "/" + height;
        out.setAttribute("aria-hidden", "true");
        out.append(...objects.map((item) => item.draw()));
        return out;
      },
    };
    if (seen.size >= 32) {
      const key = seen.keys().next().value;
      seen.delete(key);
      docs.delete(paths[key]);
    }
    seen.set(index, model);
    return model;
  }
  function relation(path, type, to, external = false) {
    const doc = refs(path) || xml(`<Relationships xmlns="${relNS}"/>`);
    const rel = doc.createElementNS(relNS, "Relationship");
    const id = fresh(new Set(all(doc, "Relationship").map((r) => attr(r, "Id"))), "rId");
    rel.setAttribute("Id", id);
    rel.setAttribute("Target", external ? to : "/" + to);
    rel.setAttribute("Type", r + "/" + type);
    if (external) rel.setAttribute("TargetMode", "External");
    doc.documentElement.append(rel);
    put(relFile(path), doc);
    return id;
  }
  function part(path, doc, kind) {
    put(path, doc);
    const manifest = get(types);
    const override = manifest.createElementNS(manifest.documentElement.namespaceURI, "Override");
    override.setAttribute("PartName", "/" + path);
    override.setAttribute(
      "ContentType",
      "application/vnd.openxmlformats-officedocument." + kind + "+xml",
    );
    manifest.documentElement.append(override);
    dirty.add(types);
  }
  function notes(path, value) {
    let note = link(path, "notesSlide");
    if (!note) {
      note = fresh(new Set(Object.keys(parts)), "ppt/notesSlides/notesSlide", ".xml");
      const doc = xml(
        `<p:notes xmlns:p="${p}" xmlns:a="${a}" xmlns:r="${r}"><p:cSld><p:spTree>${spacer}</p:spTree></p:cSld></p:notes>`,
      );
      part(note, doc, "presentationml.notesSlide");
      relation(path, "notesSlide", note);
      relation(note, "slide", path);
      const master = link(main, "notesMaster");
      if (master) relation(note, "notesMaster", master);
    }
    const doc = get(note);
    let shape = noteBody(doc);
    if (!shape) {
      shape = piece(
        '<p:sp><p:nvSpPr><p:cNvPr id="9999" name="Notes"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/></p:txBody></p:sp>',
      );
      one(doc, "spTree").append(shape);
    }
    const body = one(shape, "txBody");
    if (!body) throw unsupported();
    for (const line of paragraphs(body)) line.remove();
    for (const line of value.split(/\r?\n/))
      body.append(piece(`<a:p><a:r><a:rPr lang="zh-CN"/><a:t>${esc(line)}</a:t></a:r></a:p>`));
    dirty.add(note);
  }
  function applyLayout(path, layout, insert) {
    if (!layouts.some((x) => x.path === layout)) throw unsupported();
    if (insert) {
      const freshPath = fresh(new Set(Object.keys(parts)), "ppt/slides/slide", ".xml");
      const id = Math.max(255, ...Array.from(ids, (node) => num(node, "id"))) + 1;
      const rid = relation(main, "slide", freshPath);
      const item = piece(`<p:sldId id="${id}" r:id="${rid}"/>`);
      one(root, "sldIdLst").insertBefore(item, ids[paths.indexOf(path) + 1] || null);
      dirty.add(main);
      path = freshPath;
      part(
        path,
        xml(
          `<p:sld xmlns:p="${p}" xmlns:a="${a}" xmlns:r="${r}"><p:cSld><p:spTree>${spacer}</p:spTree></p:cSld></p:sld>`,
        ),
        "presentationml.slide",
      );
      relation(path, "slideLayout", layout);
    } else {
      const old = relsByKind(refs(path), "slideLayout")[0];
      if (!old) throw unsupported();
      old.setAttribute("Target", "/" + layout);
      dirty.add(relFile(path));
    }
    const tree = one(get(path), "spTree");
    const placeholders = all(tree, "sp").filter((sp) => one(sp, "ph"));
    for (const [i, shape] of all(get(layout), "sp")
      .filter(
        (sp) => one(sp, "ph") && !["dt", "ftr", "sldNum"].includes(attr(one(sp, "ph"), "type")),
      )
      .entries()) {
      const object = placeholders[i];
      if (object) {
        one(object, "ph").replaceWith(one(shape, "ph").cloneNode(true));
        if (one(shape, "xfrm") && one(object, "xfrm"))
          one(object, "xfrm").replaceWith(one(shape, "xfrm").cloneNode(true));
      } else {
        const clone = shape.cloneNode(true);
        one(clone, "cNvPr").setAttribute("id", String(nextId(tree)));
        for (const node of all(clone, "t")) node.textContent = "";
        if (!paragraphs(clone).length)
          one(clone, "txBody")?.append(piece("<a:p><a:r><a:t/></a:r></a:p>"));
        tree.append(clone);
      }
    }
    dirty.add(path);
  }
  function nextId(tree) {
    return all(tree, "cNvPr").reduce((m, n) => Math.max(m, num(n, "id")), 1) + 1;
  }

  const attachments = new Map();
  function insert(path, op) {
    const tree = one(get(path), "spTree");
    const id = nextId(tree);
    const image = op.kind === "picture";
    const graphic = op.kind === "table" || op.kind === "chart";
    const tag = graphic ? "graphicFrame" : image ? "pic" : "sp";
    const tagTitle = tag[0].toUpperCase() + tag.slice(1);
    const maxW = width * (graphic ? 0.62 : 0.36);
    const maxH = height * (graphic ? 0.51 : image ? 0.45 : 0.22);
    const w = Math.round(image ? Math.min(maxW, maxH * op.ratio) : maxW);
    const h = Math.round(image ? Math.min(maxH, maxW / op.ratio) : maxH);
    const xfrm = `<a:off x="${Math.round((width - w) / 2)}" y="${Math.round((height - h) * 0.63)}"/><a:ext cx="${w}" cy="${h}"/>`;
    let body = "",
      type = "",
      data = "",
      click = "";
    if (op.kind === "table") {
      type = "http://schemas.openxmlformats.org/drawingml/2006/table";
      const rows = op.rows;
      data = `<a:tbl><a:tblPr firstRow="1" bandRow="1"/><a:tblGrid>${rows[0].map(() => `<a:gridCol w="${Math.round(w / rows[0].length)}"/>`).join("")}</a:tblGrid>${rows
        .map(
          (row, i) =>
            `<a:tr h="${Math.floor(h / rows.length)}">${row.map((text) => `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr sz="1800"><a:solidFill><a:srgbClr val="${i ? "24262C" : "FFFFFF"}"/></a:solidFill></a:rPr><a:t>${esc(text)}</a:t></a:r></a:p></a:txBody><a:tcPr><a:solidFill><a:srgbClr val="${i ? "F2F2F7" : "CB4A18"}"/></a:solidFill></a:tcPr></a:tc>`).join("")}</a:tr>`,
        )
        .join("")}</a:tbl>`;
    }
    if (op.kind === "chart") {
      type = c;
      const location = fresh(new Set(Object.keys(parts)), "ppt/charts/chart", ".xml");
      const id = relation(path, "chart", location);
      const series = (tag, col, values) =>
        `<c:${tag}Ref><c:f>Sheet1!$${col}$2:$${col}$${values.length + 1}</c:f><c:${tag}Cache><c:ptCount val="${values.length}"/>${values.map((v, i) => `<c:pt idx="${i}"><c:v>${esc(v)}</c:v></c:pt>`).join("")}</c:${tag}Cache></c:${tag}Ref>`;
      const chart = xml(
        `<c:chartSpace xmlns:c="${c}" xmlns:a="${a}" xmlns:r="${r}"><c:chart><c:plotArea><c:layout/><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:ser><c:idx val="0"/><c:order val="0"/><c:cat>${series(
          "str",
          "A",
          op.rows.map((row) => row[0]),
        )}</c:cat><c:val>${series(
          "num",
          "B",
          op.rows.map((row) => Number(row[1])),
        )}</c:val></c:ser><c:axId val="1"/><c:axId val="2"/></c:barChart><c:catAx><c:axId val="1"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="b"/><c:crossAx val="2"/></c:catAx><c:valAx><c:axId val="2"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="l"/><c:crossAx val="1"/></c:valAx></c:plotArea></c:chart></c:chartSpace>`,
      );
      part(location, chart, "drawingml.chart");
      data = `<c:chart r:id="${id}"/>`;
    }
    if (op.kind === "link") {
      const address = new URL(op.url);
      if (!["https:", "http:"].includes(address.protocol)) throw Error(ui("请输入网页链接。"));
      const id = relation(path, "hyperlink", address.href, true);
      click = `<a:hlinkClick r:id="${id}"/>`;
    }
    if (graphic)
      body = `<p:xfrm>${xfrm}</p:xfrm><a:graphic><a:graphicData uri="${type}">${data}</a:graphicData></a:graphic>`;
    else {
      if (image) {
        const png =
          op.data[0] === 137 && op.data[1] === 80 && op.data[2] === 78 && op.data[3] === 71;
        if (!png && !(op.data[0] === 255 && op.data[1] === 216 && op.data[2] === 255))
          throw Error(ui("请选择 PNG 或 JPEG 图片。"));
        const file = `ppt/media/${writeId()}.${png ? "png" : "jpeg"}`;
        attachments.set(file, op.data);
        const manifest = get(types);
        const override = manifest.createElementNS(
          manifest.documentElement.namespaceURI,
          "Override",
        );
        override.setAttribute("PartName", "/" + file);
        override.setAttribute("ContentType", png ? "image/png" : "image/jpeg");
        manifest.documentElement.append(override);
        dirty.add(types);
        body = `<p:blipFill><a:blip r:embed="${relation(path, "image", file)}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>`;
      }
      const shape = ["rect", "roundRect", "ellipse"].includes(op.shape) ? op.shape : "rect";
      const fill = op.kind === "shapes" ? op.fill : "FFFFFF";
      body += `<p:spPr><a:xfrm>${xfrm}</a:xfrm><a:prstGeom prst="${shape}"><a:avLst/></a:prstGeom>${image ? "" : `<a:solidFill><a:srgbClr val="${/^[a-f0-9]{6}$/i.test(fill) ? fill : "CB4A18"}"/></a:solidFill>`}</p:spPr>`;
      if (click)
        body += `<p:txBody><a:bodyPr anchor="ctr"/><a:lstStyle/><a:p><a:pPr algn="ctr"/><a:r><a:rPr sz="2000" u="sng"><a:solidFill><a:srgbClr val="0066D5"/></a:solidFill>${click}</a:rPr><a:t>${esc(op.label || op.url)}</a:t></a:r></a:p></p:txBody>`;
    }
    tree.insertBefore(
      piece(
        `<p:${tag}><p:nv${tagTitle}Pr><p:cNvPr id="${id}" name="PAC ${id}">${click}</p:cNvPr><p:cNv${tagTitle}Pr/><p:nvPr/></p:nv${tagTitle}Pr>${body}</p:${tag}>`,
      ),
      child(tree, "extLst") || null,
    );
    dirty.add(path);
  }
  function effects(doc, op, object) {
    const slide = doc.documentElement;
    const duration = Math.max(1, Math.min(60000, Math.round(op.duration * 1000)));
    const delay = Math.max(0, Math.min(60000, Math.round(op.delay * 1000)));
    if (!Number.isFinite(duration + delay)) throw Error(ui("请输入持续时间。"));
    if (op.group === "transition") {
      child(slide, "transition")?.remove();
      if (op.name === "none") return;
      const effect = { fade: "fade", rise: 'push dir="u"', fly: 'wipe dir="r"' }[op.name];
      const node = piece(
        `<p:transition xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main" spd="${duration < 700 ? "fast" : "med"}" p14:dur="${duration}" advClick="1" ${delay ? 'advTm="' + delay + '"' : ""}><p:${effect}/></p:transition>`,
      );
      slide.insertBefore(node, child(slide, "timing") || child(slide, "extLst") || null);
      return;
    }
    const id = object?.id;
    if (!id || !/^\d+$/.test(id)) throw Error(ui("先点选要设置动画的对象。"));
    let timing = child(slide, "timing");
    if (timing && attr(one(timing, "cTn"), "id") !== "712000")
      throw Error(ui("本页包含已有动画，请在完整画布中编辑以保留效果。"));
    if (!timing) {
      if (op.name === "none") return;
      timing = piece(
        '<p:timing><p:tnLst><p:par><p:cTn id="712000" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst><p:seq concurrent="1" nextAc="seek"><p:cTn id="712001" dur="indefinite" nodeType="mainSeq"><p:childTnLst/></p:cTn><p:prevCondLst><p:cond evt="onPrev" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:prevCondLst><p:nextCondLst><p:cond evt="onNext" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:nextCondLst></p:seq></p:childTnLst></p:cTn></p:par></p:tnLst></p:timing>',
      );
      slide.insertBefore(timing, child(slide, "extLst") || null);
    }
    const list = one(one(timing, "seq"), "childTnLst");
    if (!list) throw unsupported();
    for (const item of Array.from(list.children)) {
      if (
        attr(one(item, "spTgt"), "spid") === id &&
        attr(
          all(item, "cTn").find((n) => n.hasAttribute("presetClass")),
          "presetClass",
        ) === op.group
      )
        item.remove();
    }
    if (op.name === "none") {
      if (!list.children.length) timing.remove();
      return;
    }
    const next = all(timing, "cTn").reduce((m, n) => Math.max(m, num(n, "id")), 0) + 1;
    const entrance = op.group === "entr";
    const event = op.start;
    const transition = entrance ? "in" : "out";
    const preset = op.name === "fade" ? 10 : 2;
    const target = `<p:tgtEl><p:spTgt spid="${id}"/></p:tgtEl>`;
    const behavior = `<p:cBhvr><p:cTn id="${next + 2}" dur="${duration}" fill="hold"/>${target}</p:cBhvr>`;
    const effect =
      op.group === "emph"
        ? `<p:animRot by="${op.name === "fade" ? 21600000 : op.name === "rise" ? 5400000 : -5400000}">${behavior}</p:animRot>`
        : op.name === "fade"
          ? `<p:animEffect transition="${transition}" filter="fade">${behavior}</p:animEffect>`
          : `<p:animMotion origin="layout" path="M ${entrance ? (op.name === "rise" ? "0 1" : "-1 1") : "0 0"} L ${entrance ? "0 0" : op.name === "rise" ? "0 -1" : "1 -1"} E">${behavior}</p:animMotion>`;
    const node = piece(
      `<p:par><p:cTn id="${next}" fill="hold"><p:stCondLst><p:cond delay="${event === "clickEffect" ? "indefinite" : "0"}"/></p:stCondLst><p:childTnLst><p:par><p:cTn id="${next + 1}" presetID="${op.group === "emph" ? 8 : preset}" presetClass="${op.group}" presetSubtype="0" fill="hold" nodeType="${event}"><p:stCondLst><p:cond delay="${delay}"/></p:stCondLst><p:childTnLst>${effect}</p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:par>`,
    );
    list.append(node);
  }
  function modify(index, op) {
    if (root?.documentElement.namespaceURI !== p) throw unsupported();
    const path = paths[index],
      doc = get(path);
    const object = view(index).objects.find((item) => item.id === op.id);
    if (op.kind === "notes") notes(path, op.text);
    else if (op.kind === "layout" || op.kind === "slide")
      applyLayout(path, op.path, op.kind === "slide");
    else if (op.kind === "effects") {
      effects(doc, op, object);
      dirty.add(path);
    } else if (op.kind === "format") {
      if (!object || !/^[\da-f]{6}$/i.test(op.color)) throw Error(ui("先点选一个文字对象。"));
      const runs = all(object.shape, "r");
      if (!runs.length) throw Error(ui("请选择带有文字的对象。"));
      for (const run of runs) {
        let props = child(run, "rPr");
        if (!props) {
          props = piece("<a:rPr/>");
          run.prepend(props);
        }
        props.setAttribute("sz", String(Math.round(op.size * 100)));
        props.setAttribute("b", op.bold ? "1" : "0");
        for (const n of [...props.children])
          if (["noFill", "solidFill", "gradFill", "pattFill"].includes(n.localName)) n.remove();
        const newFill = piece(`<a:solidFill><a:srgbClr val="${op.color}"/></a:solidFill>`);
        props.insertBefore(newFill, [...props.children].find((n) => n.localName !== "ln") || null);
      }
      dirty.add(path);
    } else insert(path, op);
    const allParts = unpack(bytes, () => true);
    for (const key of dirty)
      allParts[key] = strToU8(new XMLSerializer().serializeToString(get(key)));
    for (const [key, data] of attachments) allParts[key] = [data, { level: 0 }];
    return zipSync(allParts, { level: 3 });
  }
  return { view, layouts, length: paths.length, modify };
}
