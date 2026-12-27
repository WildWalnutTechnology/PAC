// ODS 和现代单文件 Numbers 都是容器。只读所需部件，并在导入线程内完成解析。
import JSZip from "jszip";
import { scan } from "./xlsxArchive.js";
import { readOds, ODS_MIME } from "./readOds.js";

const numbersHint = "文件不是可读取的 Numbers 单文件工作簿，请在 Numbers 中另存为未加密的单个文件或导出为 Excel";
const odsHint = "文件不是可读取的 ODS 工作簿，请用原软件另存为未加密的 .ods 后导入";

export async function readPortable(data, format, report = {}) {
  const numbers = format === "numbers";
  const hint = numbers ? numbersHint : odsHint;
  if (data.length < 4 || data.readUInt32LE(0) !== 0x04034b50) throw new RangeError(hint);
  const zip = await JSZip.loadAsync(data).catch(() => { throw new RangeError(hint); });
  let size = 0;
  for (const entry of Object.values(zip.files)) {
    size += entry._data?.uncompressedSize ?? 0;
    if (size > 128 * 1024 * 1024) throw new RangeError("工作簿解压后过大，请拆分文件再导入");
  }
  if (numbers) {
    // 避免第三方库自动识别同一容器内的其他文档格式。
    if (!zip.file("Index/Document.iwa") || !zip.file(/^Index\/Tables\/.+\.iwa$/).length
      || zip.file("xl/workbook.xml") || zip.file("content.xml")) throw new RangeError(hint);
    const { fromBinaryBook } = await import("./legacyXls.js");
    return fromBinaryBook(data, true);
  }
  const mime = zip.file("mimetype");
  if (!zip.file("content.xml") || !mime || mime._data.uncompressedSize > 256 || (await mime.async("string")).trim() !== ODS_MIME) {
    throw new RangeError(hint);
  }
  await scan(zip.file("META-INF/manifest.xml"), (name) => {
    if (name === "encryption-data") throw new RangeError(odsHint);
  }, null, null, 4 * 1024 * 1024);
  return readOds(zip, report);
}
