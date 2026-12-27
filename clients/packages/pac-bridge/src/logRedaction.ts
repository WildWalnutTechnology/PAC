const MASK = "[…]";

// Keep the newline count so already-split entries from an older shell retain their timestamps.
const maskBlock = (value: string) => MASK + value.replace(/[^\n]+/gu, "");

/** A tail read can start inside a key, or finish before the closing delimiter is written. */
export function redactConnectionLog(text: string) {
  const start = text.search(/-----BEGIN (?:[\da-z]+ )*PRIVATE KEY(?: BLOCK)?-----/iu);
  const end = /-----END (?:[\da-z]+ )*PRIVATE KEY(?: BLOCK)?-----/iu.exec(text);
  if (end && (start < 0 || end.index < start)) {
    const after = end.index + end[0].length;
    text = maskBlock(text.slice(0, after)) + text.slice(after);
  }
  return text
    .replace(
      /-----BEGIN (?:[\da-z]+ )*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END (?:[\da-z]+ )*PRIVATE KEY(?: BLOCK)?-----|$)/giu,
      maskBlock,
    )
    .replace(/<!\[CDATA\[[\s\S]*?(?:\]\]>|$)/gu, maskBlock)
    .replace(/^[ \t]*[a-z\d+/]{32,}={0,2}[ \t]*$/gimu, MASK)
    .replace(/((?:https?|wss?|ssh):\/\/)[^\s/]+@/giu, "$1[…]@")
    .replace(/\b(?:sk-|gh[pousr]_)[a-z\d_-]{16,}\b/giu, MASK)
    .replace(/\beyJ[a-z\d_-]+\.[a-z\d_-]+\.[a-z\d_-]+/giu, MASK)
    .replace(
      /(\bbearer[ \t]+|[?&#](?:code|key|sig|auth|session|credential)=|(?:token|secret|password|passwd|authorization|cookie|api[_-]?key|auth[_-]?key|private[_-]?key|ticket|signature)["']?[ \t]*[:=][ \t]*)[^\r\n]*/giu,
      "$1[…]",
    );
}
