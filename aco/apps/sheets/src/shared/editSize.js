// 与 /ops 保持一致。为版本、请求标识、操作名等信封字段预留空间。
export const EDIT_BODY_BYTES = 20 * 1024 * 1024;
export const MAX_OPS_BYTES = EDIT_BODY_BYTES - 1024;
const encoder = new TextEncoder();

export function jsonBytes(value) {
  const json = JSON.stringify(value);
  return /[^\x00-\x7F]/.test(json) ? encoder.encode(json).byteLength : json.length;
}

function tooLarge(action) {
  throw Object.assign(new Error(`${action}范围过大，单次编辑最多 20 MB，请缩小范围或分批操作`), {
    status: 413, code: "too_large",
  });
}

export function editBytes(ops) {
  const size = jsonBytes(ops);
  if (size > MAX_OPS_BYTES) tooLarge("编辑");
  return size;
}

// 压缩的区域指令及平铺操作可能在展开后大几万倍。在创建稠密映射前预检，
// 在生成不同长度的值时累加真实字节。不展开空白的稀疏操作不按矩形面积计费。
export class EditBudget {
  constructor(action) {
    this.action = action;
    this.remaining = MAX_OPS_BYTES;
    this.lastValue = undefined;
    this.lastBytes = 0;
  }

  check(count, bytes = 7) {
    // 最短的一项为 "A1":0,
    if (!Number.isSafeInteger(count) || count < 0 || count * bytes > this.remaining) tooLarge(this.action);
  }

  add(count, bytes) {
    this.check(count, bytes);
    this.remaining -= count * bytes;
  }

  cell(ref, value, style) {
    const key = ref.length + 4;
    if (value !== undefined) {
      if (value !== this.lastValue) {
        this.lastValue = value;
        this.lastBytes = jsonBytes(value);
      }
      this.remaining -= key + this.lastBytes;
    }
    if (style !== undefined) this.remaining -= key + (style === null ? 4 : jsonBytes(style));
    if (this.remaining < 0) tooLarge(this.action);
  }
}
