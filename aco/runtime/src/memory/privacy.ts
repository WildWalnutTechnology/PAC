/** Text that looks like a credential. A memory carrying one is dropped, not redacted. */
const SECRET_PATTERNS = [
  /(?:验证码|校验码|动态码|\bpin(?:\s*code)?|pin\s*码|\botp)\s*\d{4,8}(?!\d)/iu,
  /\bBearer\s+[a-zA-Z0-9._~+/-]{12,}/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bsk-[A-Za-z0-9_-]{20,}/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./,
  /(?:^|\s)--(?:password|passwd|passphrase|api[-_]key|access[-_]token|secret|token)(?:=|\s+)["']?[^\s"']+/i,
  /https?:\/\/[^/\s:@]+:[^/\s@]{4,}@/i,
  /\b(?:sk|rk)_(?:test|live)_[A-Za-z0-9]{12,}/,
  /\b(?:op_sa_|ops_)[A-Za-z0-9_-]{20,}/,
];
const ISSUED_TOKEN_PATTERNS = SECRET_PATTERNS.filter(
  (pattern) => !pattern.source.startsWith("(?:验证码") && !pattern.source.startsWith("(?:^|\\s)--"),
);
/**
 * "label: value" credentials. The value decides: source code and type text name the same labels
 * (`token: string`, `password = await read()`, `token: runtime.token`) without carrying one.
 */
const LABELLED_PATTERNS: ReadonlyArray<{ pattern: RegExp; min: number }> = [
  // Explicitly labelled credentials can be short, including four-digit device codes.
  {
    pattern:
      /(?:password|passwd|passphrase|密码|口令|验证码|校验码|动态码|\bpin(?:\s*code)?\b|pin\s*码|(?:one[- ]time|verification) code|\botp\b)(["']?)\s*(?:[:=：]|是|为|\bis\b)\s*(["'`]?)([^\s"'`]+)/giu,
    min: 1,
  },
  {
    pattern:
      // A credential is never written in Chinese: "Token 是四种独立的计费项" is prose, not a value.
      /(?:api[ _-]?key|secret|token|密钥)(["']?)\s*(?:[:=：]|是|为)\s*(["'`]?)([^\s"'`\p{Script=Han}\u3000-\u303f\uff00-\uffef]{6,})/giu,
    min: 6,
  },
];

const CODE_WORDS = new Set([
  "string",
  "number",
  "boolean",
  "bigint",
  "true",
  "false",
  "null",
  "nil",
  "none",
  "undefined",
  "void",
  "any",
  "unknown",
  "never",
  "object",
  "await",
  "async",
  "new",
  "this",
  "self",
  "typeof",
  "function",
  "return",
  "required",
  "optional",
  "redacted",
  "hidden",
  "masked",
  "example",
  "fixture",
  "placeholder",
  "changeme",
  "str",
  "int",
  "bool",
  "bytes",
  "option",
  "secret",
  "token",
  "password",
]);

/** A value that is an expression, a type or a placeholder rather than a literal credential. */
function codeLikeValue(raw: string, quoted: boolean) {
  const value = raw.replace(/[,;)\]}>]+$/u, "");
  if (!value) return true;
  const word = value.toLowerCase();
  if (CODE_WORDS.has(word) || CODE_WORDS.has(word.replace(/[?!]$/u, ""))) return true;
  // Masked or templated: ***, xxxx, <token>, ${TOKEN}, {{token}}, $TOKEN, %s, …
  if (/^(?:\*+|x{3,}|\.{3}|…|<[^>]*>?|\$\{.*|\{\{.*|\$[A-Z_][A-Z0-9_]*|%[sd])$/iu.test(value))
    return true;
  if (quoted) return false;
  // An unquoted value that reads as code: a call, a member path, a generic or array type.
  return (
    /^[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)+(?:\(.*)?$/u.test(value) ||
    /^[A-Za-z_$][\w$]*\(/u.test(value) ||
    /^[A-Za-z_$][\w$]*(?:<.*|\[\])$/u.test(value) ||
    /^[A-Z][A-Za-z]+$/u.test(value)
  );
}

function labelledSecret(text: string) {
  for (const { pattern, min } of LABELLED_PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      const value = match[3] ?? "";
      if (Array.from(value).length < min) continue;
      if (!codeLikeValue(value, !!match[2])) return true;
    }
  }
  return false;
}

export function looksSecret(text: string): boolean {
  // Review prompts contain JSON-encoded conversation turns. Check quoted keys
  // even when they came from an escaped JSON fragment inside another turn.
  const normalized = text.replaceAll("\\", "");
  const matches = (candidate: string) =>
    SECRET_PATTERNS.some((pattern) => pattern.test(candidate)) || labelledSecret(candidate);
  return matches(text) || (text !== normalized && matches(normalized));
}

/** Token-shaped credentials, which are never code: a run that handled one is left out whole. */
export function looksLikeIssuedToken(text: string): boolean {
  const normalized = text.replaceAll("\\", "");
  return ISSUED_TOKEN_PATTERNS.some((pattern) => pattern.test(text) || pattern.test(normalized));
}

/** Exclude the entire turn, including its reply, from automatic learning. */
export function declinesMemory(text: string): boolean {
  // "Remember" and "memorize" only ever mean memory, when addressed to the assistant rather than
  // stated about a person ("I don't remember..."). Save, store and record also describe ordinary
  // work ("don't save the temp file"), so they count only with memory or this conversation as object.
  return (
    /(?:别|不要|请勿|无需|不用|不许|禁止)\s*(?:再)?(?:记录|保存|留存|记下|记)\s*(?:我们?的?)?(?:个人信息|个人资料|隐私|姓名|名字|住址|地址|电话|手机号|联系方式|身份信息|以下内容|下面的?内容|这段话|这条消息)/u.test(
      text,
    ) ||
    /(?:别|不要|请勿|无需|不用|不许|禁止)\s*(?:再)?(?:记|记录|保存|留存)(?:\s|这件事|这个信息|这条|任何内容|下这|我的(?:地址|电话|名字)|[。！？!，,]|$)/u.test(
      text,
    ) ||
    /(?:别|不要|请勿|不用|不许)(?:再)?记(?:这|那|我说|本次|住|下来|了|[。！!，,]|$)/u.test(text) ||
    /(?:不要|别|不许|不用|无需|请勿|禁止)(?:再)?(?:把.{0,40}?)?(?:记住|记下|记忆|(?:存|写|记|保存|记录)(?:入|进|到)?(?:你的)?记忆)/u.test(
      text,
    ) ||
    /(?:不要|别|不许|不用|无需|请勿|禁止)(?:再)?(?:记录|保存|留存)(?:这次|这段|本次|这个|我们的)?(?:对话|聊天|会话)/u.test(
      text,
    ) ||
    /(?:^|[.!?;:—\-(\n]\s*|,\s*(?:(?:and|but|so|then)\s+)?)(?:(?:please|just|also)\s+)?(?:do not|don['’]t|never)\s+(?:remember|memorize)\b/iu.test(
      text,
    ) ||
    /\bplease\s+(?:do not|don['’]t|never)\s+(?:remember|memorize)\b/iu.test(text) ||
    /(?<!\b(?:i|we|you|they|he|she|it|who)\b[^.!?;:\n]{0,40})\b(?:and|but)\s+(?:please\s+)?(?:do not|don['’]t|never)\s+(?:remember|memorize)\b/iu.test(
      text,
    ) ||
    /\b(?:do not|don['’]t|never)\s+(?:save|store|record|keep)\s+(?:this|that|it|anything|any of (?:this|it))?\s*(?:to|in|into)\s+(?:your\s+)?memory\b/iu.test(
      text,
    ) ||
    /\b(?:do not|don['’]t|never)\s+(?:save|store|record|keep)\s+(?:this|our)\s+(?:conversation|chat)\b/iu.test(
      text,
    ) ||
    // A bare "don't save this." has nothing else it could be about.
    /\b(?:do not|don['’]t|never)\s+(?:save|store|record|keep)\s+(?:this|that|it)\s*(?:[.!。！]|$)/imu.test(
      text,
    )
  );
}

/** The person asks to remove something already remembered. */
export const asksToForget = (text: string) =>
  /(?:忘掉|忘了|忘记|删除|删掉|清除|清空).{0,30}(?:记忆|画像|偏好)|(?:请|帮我|把|^)(?:忘记|忘掉)|\b(?:forget (?:this|that|my|what|everything|all|about)|(?:delete|erase|remove) (?:the |my |your )?memor)/iu.test(
    text,
  );

/**
 * Whether a turn may use the memory tools. A turn that opts out of memory or carries a credential
 * may still look up and remove what it asks to forget: refusing would keep exactly what the
 * person wants gone. It never saves.
 */
export const turnAllowsMemory = (text: string, purpose: "use" | "forget" = "use") =>
  (purpose === "forget" && asksToForget(text)) || (!looksSecret(text) && !declinesMemory(text));

export const explicitMemoryChange = (prompt: string) =>
  /(?:请记住|记住[：:，, ]?|(?:以后|今后|往后)(?:都|只|请|用|改|不要|别)|更正[：:，, ]?|我的偏好|(?:以后|今后|往后|一律|统一)改成|不再使用|\b(?:remember (?:that|this|my)|from now on|correction:|i (?:now )?prefer|always use|never use)\b)/iu.test(
    prompt,
  ) && !declinesMemory(prompt);
