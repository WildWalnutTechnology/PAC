import { parentPort, workerData } from "node:worker_threads";
import { parseNetworkTable } from "./netData.js";

// 防止大量重复的 XPath 结果在回传时占用主线程内存。
const { source, fn, args } = workerData;
const value = parseNetworkTable(source, fn, args);
const bytes = Buffer.byteLength(JSON.stringify(value));
// 除了响应正文，也给数组、单元格和行头留出预算。空串和小整数不应按 1 个字节估算。
const cost = Array.isArray(value) ? value.reduce((sum, line) => sum + 48 + line.length * 16, bytes) : bytes;
parentPort.postMessage(bytes <= 16 * 1024 * 1024 && cost <= 24 * 1024 * 1024
  ? { value, bytes, cost } : { value: "#N/A", bytes: 6 });
