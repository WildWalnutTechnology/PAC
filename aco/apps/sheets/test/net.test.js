import { test } from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { gzipSync } from "node:zlib";
import { applyOp, newSheet } from "../src/shared/model.js";
import { evaluateWorkbook, netCalls } from "../src/shared/formula.js";
import { toCsv } from "../src/server/io.js";
import { networkBatch, NetworkTables, prepareNet } from "../src/server/net.js";
import { parseNetworkTable } from "../src/server/netData.js";
import { fetchPublicText, MAX_BYTES, publicAddress } from "../src/server/publicText.js";

// 不通过真实网络。DNS、字节流、重定向、错误和工作线程都可在离线环境复现。
const url = "https://data.example.org/orders.csv";
const source = (text, type = "text/csv") => ({ bytes: Buffer.from(text), type });
const parse = (text, type, fn, ...args) => parseNetworkTable(source(text, type), fn, [url, ...args]);
const response = (statusCode, headers, body = "") =>
  Object.assign(Readable.from([Buffer.from(body)]), { statusCode, headers });
const dns = async () => [{ address: "8.8.8.8" }];

test("IMAGE 重用公开地址检查、压缩及解压上限，只向浏览器返回有尺寸的位图", async () => {
  const data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const bytes = Buffer.from(data, "base64");
  let calls = 0;
  const service = new NetworkTables(async (address, options) => {
    calls++;
    assert.equal(options.limitBytes, 2 * 1024 * 1024);
    return fetchPublicText(address, {
      ...options, dns,
      get: async (target) => {
        if (target.pathname === "/redirect") return response(302, { location: "https://127.0.0.1/preview" });
        if (target.pathname === "/html") return response(200, { "content-type": "image/png" }, "<script></script>");
        if (target.pathname === "/vector") return response(200, { "content-type": "image/svg+xml" }, "<svg/>");
        if (target.pathname === "/data") return response(200, { "content-encoding": "gzip" }, gzipSync(Buffer.alloc(options.limitBytes + 1)));
        if (target.pathname === "/length") return response(200, { "content-length": options.limitBytes + 1 }, bytes);
        if (target.pathname === "/huge") {
          const large = Buffer.from(bytes);
          large.writeUInt32BE(10000, 16);
          large.writeUInt32BE(5000, 20);
          return response(200, {}, large);
        }
        return response(200, { "content-type": "application/octet-stream" }, bytes);
      },
    });
  });
  const sample = { fn: "IMAGE", args: [url] };
  const batch = await networkBatch([sample, sample], false, service);
  assert.deepEqual(batch.results, [[["data:image/png;base64," + data]], [["data:image/png;base64," + data]]]);
  await service.read("IMAGE", [url], true);
  assert.equal(calls, 1);
  for (const [path, code] of Object.entries({ redirect: "#REF!", html: "#VALUE!", vector: "#VALUE!", data: "#N/A", length: "#N/A", huge: "#VALUE!" })) {
    const result = await service.read("IMAGE", [new URL("/" + path, url).href]);
    assert.equal(result.value, code, path);
    assert.equal(result.at, 0);
  }
});

test("公开文本取数只使用已检查的地址，每次跳转重新校验，无需真实网络", async () => {
  for (const address of ["127.0.0.1", "10.0.0.1", "192.168.1.1", "169.254.1.2", "::1", "::ffff:127.0.0.1", "fe80::1", "fc00::1", "2001:db8::1"]) {
    assert.equal(publicAddress(address), false, address);
  }
  assert.equal(publicAddress("2606:4700:4700::1111"), true);
  const calls = [];
  const get = async (target, address) => {
    calls.push([target.href, address]);
    if (calls.length === 1) return response(302, { location: "/week.tsv?q=1" });
    return response(200, { "content-type": "text/plain", "content-encoding": "gzip" }, gzipSync("地区\t数值\n华东\t2\n"));
  };
  const file = await fetchPublicText(url, { dns, get });
  assert.deepEqual(calls, [[url, "8.8.8.8"], ["https://data.example.org/week.tsv?q=1", "8.8.8.8"]]);
  assert.equal(file.tsv, true);
  assert.deepEqual(parseNetworkTable(file, "IMPORTDATA", [url]), [["地区", "数值"], ["华东", 2]]);
  const unused = () => assert.fail("拒绝的地址不应建立连接");
  await assert.rejects(fetchPublicText("file:///file.csv", { dns, get: unused }), /#VALUE!/);
  await assert.rejects(fetchPublicText("https://user@data.example.org/", { dns, get: unused }), /#VALUE!/);
  await assert.rejects(fetchPublicText(url, { dns: async () => [...await dns(), { address: "::1" }], get: unused }), /#REF!/);
  for (const location of ["http://data.example.org/", "https://127.0.0.1/test"]) {
    let requests = 0;
    await assert.rejects(fetchPublicText(url, { dns, get: async () => (++requests, response(301, { location })) }), /#REF!/);
    assert.equal(requests, 1);
  }
});

test("网络读取限制声明大小、传输和解压后的字节数，也会响应取消并关闭数据流", async () => {
  for (const stream of [
    response(200, { "content-length": String(MAX_BYTES + 1) }),
    response(503, {}, "暂不可用"),
    response(200, {}, Buffer.alloc(MAX_BYTES + 1)),
    response(200, { "content-encoding": "gzip" }, gzipSync(Buffer.alloc(MAX_BYTES + 1))),
  ]) {
    await assert.rejects(fetchPublicText(url, { dns, get: async () => stream }), /#N\/A/);
    assert.equal(stream.destroyed, true);
  }
  const controller = new AbortController();
  const hanging = fetchPublicText(url, {
    dns: () => new Promise(() => {}), signal: controller.signal, get: () => assert.fail("不应建立连接"),
  });
  controller.abort();
  await assert.rejects(hanging, /#N\/A/);
});

test("IMPORTDATA 识别国标编码、引号、换行、分隔符和区域数字，保留文本编号与等号", () => {
  const csv = (text, ...args) => parse(text, "text/csv", "IMPORTDATA", ...args);
  const rows = csv('\ufeff编号;金额;备注\r\n007;1.230,50;"早;晚"\r\n12345678901234567;0,5;"两行\n文字"\r\n3;=1+1;"a""b"\n', ";", "de_DE");
  assert.deepEqual(rows, [
    ["编号", "金额", "备注"], ["007", 1230.5, "早;晚"], ["12345678901234567", 0.5, "两行\n文字"], [3, "=1+1", 'a"b'],
  ]);
  assert.deepEqual(csv(Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0x2c, 0x33])), [["中文", 3]]);
  assert.deepEqual(csv("甲\t乙\n57\t1,206", "\\t"), [["甲", "乙"], [57, 1206]]);
  assert.deepEqual(csv("000,001,002\n1,2,3"), [["000", "001", "002"], [1, 2, 3]]);
  assert.equal(csv("a,b", "||"), "#VALUE!");
  assert.equal(csv("1,2", ",", "unrecognized/locale"), "#VALUE!");
  assert.equal(csv('张三,"未结束'), "#N/A");
  assert.equal(csv("x,".repeat(1000) + "y"), "#N/A");
  assert.equal(csv("1,2,3\n".repeat(83334)), "#N/A");
});

test("IMPORTHTML 采用网页里的实际列表顺序，支持隐式标签、跨行跨列与内部链接", () => {
  const html = `<!doctype html><ul><li>一<ol><li>下级</ol><li>二</ul><ol><li>三 <a href="/more">详情</a></ol>
    <TABLE><thead><tr><th rowspan=2>区域<th colspan=2>指标<tr><th>销售<th>金额</thead>
    <tbody><tr><td>华北<br>一部<td>3<td>1.238,50</tbody></TABLE>
    <table><tr><td>第二张表格<td><b>汇总</b></table>`;
  const read = (...args) => parse(html, "text/html", "IMPORTHTML", ...args);
  assert.deepEqual(read("table", 1, "de_DE"), [["区域", "指标", ""], ["", "销售", "金额"], ["华北 一部", 3, 1238.5]]);
  assert.deepEqual(read("TABLE", 2), [["第二张表格", "汇总"]]);
  assert.deepEqual(read("list", 1), [["一"], ["二"]]);
  assert.deepEqual(read("list", 2), [["下级"]]);
  assert.deepEqual(read("list", 3), [["三 详情"]]);
  assert.equal(read("list", 4), "#N/A");
  assert.equal(read("table", 0), "#VALUE!");
  assert.equal(read("rows", 1), "#VALUE!");
  assert.equal(parse("<table><tr><td colspan='1200'>x", "text/html", "IMPORTHTML", "table", 1), "#N/A");
  const xml = (q) => parse(html, "text/html", "IMPORTXML", q);
  assert.deepEqual(xml("//a/@href"), [["/more"]]);
  assert.deepEqual(xml("count(//table)"), [[2]]);
  assert.deepEqual(xml("string(//b)"), [["汇总"]]);
  assert.deepEqual(xml("boolean(//a)"), [[true]]);
});

test("IMPORTXML 识别命名空间、属性、区域设置及空结果，IMPORTFEED 兼容 RSS 和 Atom", () => {
  const xml = (...args) => parse('<root xmlns:s="urn:store"><s:price id="03">5,61</s:price></root>', "application/xml", "IMPORTXML", ...args);
  assert.deepEqual(xml("//s:price/@id"), [["03"]]);
  assert.deepEqual(xml("//s:price", "de_DE"), [[5.61]]);
  assert.equal(xml("//none"), "#N/A");
  assert.equal(xml("["), "#VALUE!");
  const rss = `<rss><channel><title>公司</title><link>https://data.example.org/</link>
    <item><title>开业</title><author>小李</author><description>摘要</description></item>
    <item><title>公告</title></item></channel></rss>`;
  const read = (...args) => parse(rss, "application/rss+xml", "IMPORTFEED", ...args);
  assert.deepEqual(read("feed"), [["公司", "", "", "https://data.example.org/"]]);
  assert.deepEqual(read("items title", true, 1), [["Title"], ["开业"]]);
  assert.deepEqual(read("items summary"), [["摘要"], [""]]);
  assert.equal(read("items", false, 0), "#VALUE!");
  assert.equal(read("feed x"), "#VALUE!");
  const atom = `<feed xmlns="http://www.w3.org/2005/Atom"><title>门店</title>
    <entry><title>开业</title><author><name>陈晓琳</name></author><link rel="self" href="ignore"/>
      <link rel="alternate" href="/orders"/><updated>2026-01-01</updated><summary>摘要</summary></entry>
    </feed>`;
  assert.deepEqual(parse(atom, "application/atom+xml", "IMPORTFEED"), [["开业", "陈晓琳", "/orders", "2026-01-01", "摘要"]]);
});

test("同时使用相同来源只读取一次，手动更新跳过缓存，失败不替换已有结果", async () => {
  let requests = 0, fail = false, active = 0, max = 0;
  const service = new NetworkTables(async () => {
    requests++;
    if (fail) throw new Error("#REF!");
    max = Math.max(max, ++active);
    await new Promise((r) => setImmediate(r));
    active--;
    return source("区域,数值\n华东," + requests);
  });
  const call = { fn: "IMPORTDATA", args: [url] };
  const data = [["区域", "数值"], ["华东", 1]];
  const { results, timestamps, costs } = await networkBatch([call, call], false, service);
  assert.equal(requests, 1);
  assert.deepEqual(results, [data, data]);
  assert.ok(timestamps[0] > 0);
  assert.equal(timestamps[0], timestamps[1]);
  assert.ok(costs[0] > Buffer.byteLength(JSON.stringify(data)));
  assert.equal((await service.read(call.fn, call.args)).at, timestamps[0]);
  assert.equal(requests, 1);
  assert.equal((await service.read(call.fn, call.args, true)).value[1][1], 2);
  fail = true;
  assert.equal((await service.read(call.fn, call.args, true)).value, "#REF!");
  assert.equal(service.peek(call.fn, call.args).value[1][1], 2);
  fail = false;
  await Promise.all([1, 2, 3, 4].map((n) => service.read(call.fn, [url + "?n=" + n])));
  assert.equal(max, 2);
  assert.equal((await service.read("BAD", [])).value, "#NAME?");
  assert.equal((await service.read("IMPORTDATA", [{}])).value, "#VALUE!");
  assert.equal((await service.read("IMPORTDATA", ["a".repeat(17000)])).value, "#VALUE!");
  const huge = { read: async () => ({ value: [["data"]], bytes: 13 * 1024 * 1024, cost: 13 * 1024 * 1024, at: 1 }) };
  const split = await networkBatch([call, call], false, huge);
  assert.deepEqual(split.results, [[["data"]], null]);
  assert.deepEqual(split.timestamps, [1, 0]);
});

test("导出只计算命中的公式分支，动态地址、文本和未使用的来源不触网，CSV 包含展开值", async () => {
  const seen = [];
  const service = new NetworkTables(async (href) => {
    seen.push(href);
    return source(href === url ? "地区,订单\n华北,3\n华东,2" : "9");
  });
  const sheet = newSheet("汇总", "s1"), doc = { sheets: [sheet] };
  sheet.cells = {
    A1: `=IMPORTDATA("${url}")`, C1: `=SUM(B2:B3)`, D1: `=IF(C1=5,IMPORTDATA("${url}?extra"),0)`,
    C2: `=IF(FALSE,IMPORTDATA("${url}?unused"),100)`,
    C3: `=IMPORTDATA("${url}?text")`, D2: "=IMPORTDATA(D3)", D3: url,
  };
  sheet.styles.C3 = { nf: "@" };
  const opts = await prepareNet(doc, netCalls, service);
  const v = evaluateWorkbook(doc.sheets, opts).values["汇总"];
  assert.deepEqual(seen, [url, url + "?extra"]);
  assert.deepEqual([v.A1, v.C1, v.D1, v.C2, v.C3, v.D2], ["地区", 5, 9, 100, sheet.cells.C3, "#VALUE!"]);
  assert.match(toCsv(doc, sheet.id, opts), /地区,订单,5,9\r\n华北,3,100,#VALUE!/);
});

test("网络展开结果未就绪或被占用时，保留上次透视表，含未选锚点的源区域", () => {
  const src = newSheet("明细", "source"), report = newSheet("汇总", "report");
  const doc = { sheets: [src, report] };
  const pivot = { source: { sheet: src.id, range: "B1:C3" }, rows: [1], cols: [], values: [{ col: 2, agg: "sum" }] };
  src.cells.A1 = `=IMPORTDATA("${url}")`;
  const refresh = (netFetch) => applyOp(doc, { type: "pivot", sheet: report.id, pivot }, { netFetch });
  const ready = () => [["编号", "地区", "数量"], [1, "华东", 3], [2, "华东", 9]];
  refresh(ready);
  assert.ok(Object.values(report.cells).includes(12));
  const snapshot = structuredClone(report.cells);
  for (const value of [undefined, null, "#REF!", "#N/A"]) {
    assert.throws(() => refresh(() => value), /网络数据尚未就绪/);
    assert.deepEqual(report.cells, snapshot);
  }
  src.cells.B3 = "已有内容";
  assert.throws(() => refresh(ready), /网络数据尚未就绪/);
  assert.deepEqual(report.cells, snapshot);
  delete src.cells.B3;
  refresh(() => [["编号", "地区", "数量"], [1, "华东", 5], [2, "华东", 10]]);
  assert.ok(Object.values(report.cells).includes(15));
});
