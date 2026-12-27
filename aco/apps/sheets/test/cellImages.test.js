import { test } from "node:test";
import assert from "node:assert/strict";
import JSZip from "jszip";
import { fromXlsx, toXlsx } from "../src/server/io.js";
import { newSheet } from "../src/shared/model.js";

const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const gif = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
const namespace = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const relationships = (list) => '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + list.join("") + "</Relationships>";
const link = (id, kind, path, target = "") =>
  `<Relationship Id="${id}" Type="${namespace}/${kind}" Target="${path}" ${target}/>`;
const packageBytes = (zip) => zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });

async function fixture(sheets, links) {
  const zip = await JSZip.loadAsync(await toXlsx({ sheets }));
  const path = "xl/_rels/workbook.xml.rels";
  const xml = await zip.file(path).async("string");
  zip.file(path, xml.replace("</Relationships>", links.join("") + "</Relationships>"));
  zip.file("xl/media/main.png", png.split(",")[1], { base64: true });
  zip.file("xl/media/second.gif", gif.split(",")[1], { base64: true });
  return zip;
}

test("Excel 原生单元格图片按值元数据、结构字段和关系索引匹配，保留重复图片、真实错误与动态数组", async () => {
  const first = newSheet("门店", "store"), second = newSheet("图片", "other");
  first.cells = { A1: 1, A2: 2, A3: 3, A4: 4, A5: 5, A6: 6, C1: "#VALUE!", D1: "=1/0", E1: "=SEQUENCE(3)" };
  first.styles.A1 = { bg: "#eaf1ff", b: true };
  second.cells = { A1: 2, A2: 1 };
  second.images = [{ id: "display", src: gif, x: 350, y: 120, w: 130, h: 80 }];
  const zip = await fixture([first, second], [
    link("rich", "rdRichValue", "richData/rdrichvalue.xml"),
    link("keys", "rdRichValueStructure", "richData/rdrichvaluestructure.xml"),
    link("relation", "richValueRel", "richData/richValueRel.xml"),
  ]);

  const future = [2, 1, 0, 3, 4].map((n) => `<bk><extLst><ext><xlrd:rvb i="${n}"/></ext></extLst></bk>`);
  const values = [1, 0, 2, 3, 4].map((n) => `<bk><rc t="2" v="${n}"/></bk>`);
  zip.file("xl/metadata.xml", `<metadata xmlns:xlrd="urn:rich">
    <metadataTypes><metadataType name="XLDAPR"/><metadataType name="XLRICHVALUE"/></metadataTypes>
    <futureMetadata name="XLDAPR"><bk/></futureMetadata>
    <futureMetadata name="XLRICHVALUE">${future.join("")}</futureMetadata>
    <cellMetadata><bk><rc t="1" v="0"/></bk></cellMetadata>
    <valueMetadata>${values.join("")}<bk><rc t="1" v="0"/></bk></valueMetadata>
  </metadata>`);
  zip.file("xl/richData/rdrichvaluestructure.xml", `<rvStructures>
    <s t="_stock"><k n="Name" t="s"/></s>
    <s t="_localImage"><k n="Text" t="s"/><k n="_rvRel:LocalImageIdentifier" t="i"/></s>
  </rvStructures>`);
  zip.file("xl/richData/rdrichvalue.xml", `<rvData>
    <rv s="0"><v>0</v></rv><rv s="1"><v>主图</v><v>1</v></rv>
    <rv s="1"><v>另一张</v><v>0</v></rv><rv s="1"><v>外链</v><v>2</v></rv>
    <rv s="1"><v>丢失</v><v>5</v></rv>
  </rvData>`);
  zip.file("xl/richData/richValueRel.xml", `<richValueRels xmlns:q="${namespace}"><rel q:id="b"/><rel q:id="a"/><rel q:id="c"/></richValueRels>`);
  zip.file("xl/richData/_rels/richValueRel.xml.rels", relationships([
    link("a", "image", "/xl/media/main.png"), link("b", "image", "../media/second.gif"),
    link("c", "image", "/xl/media/main.png", 'TargetMode="External"'),
  ]));
  for (const i of [1, 2]) {
    const path = "xl/worksheets/sheet" + i + ".xml";
    const xml = await zip.file(path).async("string");
    zip.file(path, xml.replace(/(<c r="A\d+"[^>]*)><v>(\d+)<\/v>/g, '$1 t="e" vm="$2"><v>#VALUE!</v>')
      .replace('<c r="C1"', '<c r="C1" vm="1"').replace('<c r="D1"', '<c r="D1" vm="1"'));
  }
  const sheets = await fromXlsx(await packageBytes(zip));
  for (const [a, b] of [sheets, await fromXlsx(await toXlsx({ sheets }))]) {
    assert.equal(a.styles.A1.img, png);
    assert.equal(a.styles.A2.img, gif);
    assert.equal(a.styles.A1.b, true);
    assert.equal(a.styles.A1.bg.toLowerCase(), "#eaf1ff");
    assert.equal(a.cells.A1, undefined);
    for (const ref of ["A3", "A4", "A5", "A6", "C1"]) assert.equal(a.cells[ref], "#VALUE!", ref);
    assert.equal(a.cells.D1, "=1/0");
    assert.equal(a.cells.E1, "=SEQUENCE(3)");
    assert.equal(a.cells.E2, undefined);
    assert.equal(b.styles.A1.img, gif);
    assert.equal(b.styles.A2.img, png);
    assert.equal(b.images.length, 1);
    assert.equal(b.images[0].src, gif);
  }
});

test("WPS DISPIMG 只恢复名称唯一且关系有效的本地图片，缺图、文本和动态公式原样保留", async () => {
  const sheet = newSheet("门店", "store");
  const display = (id) => `=_xlfn.DISPIMG("${id}",1)`;
  const cells = {
    A1: display("ID_blue"), A2: '=DISPIMG("ID_red", 1)', A3: display("ID_blue"),
    B1: display("ID_external"), B2: display("ID_missing"), B3: display("ID_duplicate"),
    C1: display("ID_bad"), C2: '=DISPIMG(D2,1)', C3: '=IF(TRUE,DISPIMG("ID_blue",1),"")',
    D2: "ID_red", E3: display("ID_blue"),
  };
  sheet.cells = cells;
  sheet.styles.E3 = { nf: "@" };
  const zip = await fixture([sheet], [link("wps", "cellImage", "cellimages.xml")]);
  const pairs = [["ID_red", "r1"], ["ID_blue", "r5"], ["ID_external", "r6"], ["ID_bad", "r7"], ["ID_duplicate", "r1"], ["ID_duplicate", "r5"]];
  const images = pairs.map(([name, id]) => `<etc:cellImage><xdr:pic>
     <xdr:nvPicPr><xdr:cNvPr id="1" name="${name}"/></xdr:nvPicPr>
     <xdr:blipFill><a:blip r:embed="${id}"/></xdr:blipFill></xdr:pic></etc:cellImage>`);
  zip.file("xl/cellimages.xml", `<etc:cellImages xmlns:etc="http://www.wps.cn/officeDocument/2017/etCustomData"
    xmlns:xdr="urn:xdr" xmlns:a="urn:drawing" xmlns:r="${namespace}">${images.join("")}</etc:cellImages>`);
  zip.file("xl/media/bad.png", "not an image");
  zip.file("xl/_rels/cellimages.xml.rels", relationships([
    link("r1", "image", "media/main.png"), link("r5", "image", "media/second.gif"),
    link("r6", "image", "media/main.png", 'TargetMode="External"'), link("r7", "image", "media/bad.png"),
  ]));
  const [book] = await fromXlsx(await packageBytes(zip));
  assert.deepEqual([book.styles.A1.img, book.styles.A2.img, book.styles.A3.img], [gif, png, gif]);
  assert.equal(book.cells.A1, undefined);
  for (const key of ["B1", "B2", "B3", "C1", "C2", "C3", "D2", "E3"]) assert.equal(book.cells[key], cells[key], key);
  assert.equal(book.images.length, 0);
});
