// 敏感信息识别（飞书「为什么云文档提示包含敏感信息」）：手机号、身份证号、银行卡号。
// 只做提示：分享对话框里显示，选择「互联网上获得链接的人」前要确认。

const PHONE = /(?<![\d])1[3-9]\d{9}(?![\d])/g;
const ID_CARD = /(?<![\dXx])[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?![\dXx])/g;
const BANK = /(?<![\d])(?:62|4\d|5[1-5])\d{14,17}(?![\d])/g;
const ID_WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
const ID_CHECK = "10X98765432";

function idValid(s) {
  let sum = 0;
  for (let i = 0; i < 17; i++) sum += Number(s[i]) * ID_WEIGHTS[i];
  return ID_CHECK[sum % 11] === s[17].toUpperCase();
}

function luhn(s) {
  let sum = 0;
  for (let i = 0; i < s.length; i++) {
    let d = Number(s[s.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

const mask = (s) => (s.length <= 7 ? s : `${s.slice(0, 3)}${"*".repeat(s.length - 7)}${s.slice(-4)}`);

/** 返回 [{ kind: "phone" | "idcard" | "bankcard", label, count, samples: [打码后的值] }] */
export function findSensitive(text) {
  const src = String(text ?? "");
  const out = [];
  const add = (kind, label, values) => {
    const uniq = [...new Set(values)];
    if (uniq.length) out.push({ kind, label, count: uniq.length, samples: uniq.slice(0, 3).map(mask) });
  };
  const ids = (src.match(ID_CARD) ?? []).filter(idValid);
  // 身份证号里不会再算成银行卡或手机号
  const rest = ids.reduce((s, v) => s.split(v).join(" "), src);
  add("idcard", "身份证号", ids);
  const banks = (rest.match(BANK) ?? []).filter(luhn);
  add("bankcard", "银行卡号", banks);
  add("phone", "手机号", (banks.reduce((s, v) => s.split(v).join(" "), rest).match(PHONE) ?? []));
  return out;
}
