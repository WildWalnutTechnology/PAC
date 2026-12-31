// 词典（飞书「在文档中使用词典功能」）：选中一个词，查释义。
// 英文单词查 Free Dictionary（音标、词性、释义、例句），其它（中文词、专有名词）查百科摘要（百度百科 / 维基百科）。
// 只访问这几个固定的公开站点，结果在内存里缓存一小时。

const TIMEOUT_MS = 8000;
const cache = new Map();
const TTL = 3600_000;

async function getJson(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { accept: "application/json", "user-agent": "PACDocs/1.0 (dictionary)" } });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/** 把 Free Dictionary 的返回整理成 {phonetic, audio, meanings:[{pos, defs:[{text, example}]}]} */
export function parseEnglish(data) {
  if (!Array.isArray(data) || !data.length) return null;
  const first = data[0];
  const phonetics = data.flatMap((d) => d.phonetics ?? []);
  const meanings = [];
  for (const d of data) {
    for (const m of d.meanings ?? []) {
      let slot = meanings.find((x) => x.pos === m.partOfSpeech);
      if (!slot) meanings.push((slot = { pos: m.partOfSpeech, defs: [] }));
      for (const def of m.definitions ?? []) {
        if (slot.defs.length < 4) slot.defs.push({ text: def.definition, example: def.example ?? "" });
      }
    }
  }
  return {
    word: first.word,
    phonetic: first.phonetic || phonetics.find((p) => p.text)?.text || "",
    audio: phonetics.find((p) => p.audio)?.audio || "",
    meanings: meanings.slice(0, 4),
  };
}

export function parseWiki(data, lang) {
  if (!data || data.type === "disambiguation" || !data.extract) return null;
  return {
    title: data.title,
    description: data.description ?? "",
    extract: data.extract,
    url: data.content_urls?.desktop?.page ?? `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(data.title)}`,
  };
}

export function parseBaike(data) {
  if (!data || !data.abstract) return null;
  return {
    title: String(data.title ?? data.key ?? ""),
    description: String(data.desc ?? ""),
    extract: String(data.abstract),
    url: String(data.url ?? "").replace(/^http:/, "https:"),
  };
}

const wikipedia = (q, lang) =>
  getJson(`https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(q.replace(/ /g, "_"))}`).then((d) => parseWiki(d, lang), () => null);
const baike = (q) =>
  getJson(`https://baike.baidu.com/api/openapi/BaikeLemmaCardApi?scope=103&format=json&appid=379020&bk_length=600&bk_key=${encodeURIComponent(q)}`).then(parseBaike, () => null);

export async function lookup(raw) {
  const q = String(raw ?? "").trim().replace(/\s+/g, " ").slice(0, 80);
  if (!q) return { query: "", english: null, wiki: null };
  const hit = cache.get(q.toLowerCase());
  if (hit && Date.now() - hit.at < TTL) return hit.value;
  const isEnglish = /^[A-Za-z][A-Za-z' -]*$/.test(q);
  const hasCjk = /[㐀-鿿]/.test(q);
  const [english, wiki] = await Promise.all([
    isEnglish && q.split(" ").length <= 3
      ? getJson(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(q.toLowerCase())}`).then(parseEnglish, () => null)
      : null,
    // 中文词先查百度百科（国内网络访问不到维基百科），再查中文维基；其它先查英文维基再查百科
    hasCjk
      ? baike(q).then((r) => r ?? wikipedia(q, "zh"))
      : wikipedia(q, "en").then((r) => r ?? baike(q)),
  ]);
  const value = { query: q, english, wiki };
  cache.set(q.toLowerCase(), { at: Date.now(), value });
  if (cache.size > 500) cache.delete(cache.keys().next().value);
  return value;
}
