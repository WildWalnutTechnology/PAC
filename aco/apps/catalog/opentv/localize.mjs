// OpenTV keeps some labels in dictionaries and others next to the JSX.
// For the pinned upstream revision, compile only literal bilingual UI strings.
// User data, interpolation expressions and non-display fields are never looked up.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import ts from "typescript";

const extract = process.argv.includes("--extract");
const terms = new Set();
const slots = (text) => (text.match(/\{\w+\}/g) || []).sort().join("|");
const changes = new Map();
const root = "web/src";
const isText = (node) => ts.isStringLiteralLike(node) || ts.isTemplateExpression(node);
const chinese = /\p{Script=Han}/u;

function message(node) {
  if (ts.isStringLiteralLike(node)) return node.text;
  return (
    node.head.text +
    node.templateSpans.map(({ literal }, n) => "{" + n + "}" + literal.text).join("")
  );
}

function visible(text) {
  return (
    /[A-Za-z]{2}/.test(text) &&
    !/[\p{Script=Han}\p{Script=Hangul}\p{Script=Kana}\p{Script=Hiragana}]/u.test(text) &&
    !/^(?:https?:\/\/|[a-z0-9]+(?:[-_][a-z0-9]+)+$|[a-z]{2}-[A-Z]{2}$)/.test(text)
  );
}

function rewrite(file) {
  const code = readFileSync(file, "utf8");
  const src = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);
  const edits = [];
  const dictionary =
    file.includes("/i18n/") || file.endsWith("/updateReady.ts") || file === "shared/storage.ts";
  const validation = file === "shared/node-validation.ts";
  const helper = relative(dirname(file), "shared/pac-text.ts").replace(/^[^.]/, "./$&");

  function visit(node, english = false, inFunction = false) {
    if (ts.isCallExpression(node) && node.expression.getText() === "pacCopy") {
      const [zh, en, ...args] = node.arguments;
      if (
        !ts.isStringLiteral(zh) ||
        !ts.isStringLiteral(en) ||
        slots(zh.text) !== slots(en.text) ||
        args.length !== (en.text.match(/\{\d+\}/g) || []).length
      ) {
        throw new Error("Invalid bilingual template in " + file + ": " + node.getText());
      }
      terms.add(en.text);
      for (const arg of args) visit(arg, false, inFunction);
      return;
    }
    if (
      ts.isArrayLiteralExpression(node) &&
      /\/(?:LoginNotice|RecoverableMedia|TemplateDetailModal)\.tsx$/.test(file) &&
      node.elements.length === 2 &&
      node.elements.every(ts.isStringLiteral) &&
      chinese.test(node.elements[0].text) &&
      visible(node.elements[1].text)
    ) {
      visit(node.elements[1], true, inFunction);
      return;
    }
    if (
      file.endsWith("/TemplateDetailModal.tsx") &&
      ts.isIfStatement(node) &&
      node.expression.getText() === "!zh"
    ) {
      visit(node.thenStatement, true, true);
      if (node.elseStatement) visit(node.elseStatement);
      return;
    }
    if (ts.isCaseClause(node)) {
      for (const statement of node.statements) visit(statement, english, inFunction);
      return;
    }
    if (ts.isTypeNode(node) || ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isPropertyAssignment(node) || ts.isVariableDeclaration(node)) {
      const key = node.name.text;
      if (key === "DEMO_CHIPS_EN" || key === "NODE_TYPE_LABELS_EN" || key === "tabTitlesEn")
        english = true;
      if (validation && key === "kindLabelEn") english = true;
      if (dictionary && /^(?:en-US|en(?:[A-Z].*)?|.*En|englishIssues|discord)$/.test(key))
        english = true;
      if (["platform", "key", "locale", "id", "value", "keywords"].includes(key)) return;
      if (
        node.initializer &&
        ts.isPropertyAssignment(node) &&
        typeof key === "string" &&
        /^(?:en|(?:title|subtitle|label|desc|posterTag|badge|name)En)$/.test(key) &&
        ts.isObjectLiteralExpression(node.parent) &&
        node.parent.properties.some(
          (p) => p.name?.text === (key === "en" ? "zh" : key.slice(0, -2) + "Zh"),
        ) &&
        ts.isStringLiteralLike(node.initializer) &&
        visible(node.initializer.text)
      ) {
        terms.add(node.initializer.text);
        if (!validation) {
          edits.push([
            node.getStart(),
            node.end,
            "get " + key + "() { return pacText(" + node.initializer.getText() + "); }",
          ]);
        }
        return;
      }
      if (node.initializer) visit(node.initializer, english, inFunction);
      return;
    }
    if (
      validation &&
      ts.isIfStatement(node) &&
      node.expression.getText() === "locale !== 'zh-CN'"
    ) {
      visit(node.thenStatement, true, true);
      if (node.elseStatement) visit(node.elseStatement);
      return;
    }
    if (
      ts.isConditionalExpression(node) &&
      node.condition.getText() === "isZh" &&
      ts.isObjectLiteralExpression(node.whenTrue) &&
      ts.isObjectLiteralExpression(node.whenFalse)
    ) {
      const chineseLabels = new Map(
        node.whenTrue.properties
          .filter(ts.isPropertyAssignment)
          .map((p) => [p.name.getText(), p.initializer]),
      );
      for (const prop of node.whenFalse.properties) {
        if (!ts.isPropertyAssignment(prop)) continue;
        const counterpart = chineseLabels.get(prop.name.getText());
        if (
          counterpart &&
          isText(counterpart) &&
          chinese.test(message(counterpart)) &&
          isText(prop.initializer)
        )
          visit(prop.initializer, true, true);
      }
      return;
    }
    if (
      ts.isConditionalExpression(node) &&
      isText(node.whenTrue) &&
      isText(node.whenFalse) &&
      /(?:\b(?:isZh|zh|isChinese|isZhCN|isCN|zhCN)\b|['"]zh-CN['"])/.test(node.condition.getText())
    ) {
      const a = node.whenTrue,
        b = node.whenFalse;
      if (chinese.test(message(a)) !== chinese.test(message(b))) {
        visit(node.condition);
        visit(a, !chinese.test(message(a)), true);
        visit(b, !chinese.test(message(b)), true);
        return;
      }
    }
    if (
      english &&
      isText(node) &&
      !ts.isElementAccessExpression(node.parent) &&
      !ts.isBinaryExpression(node.parent) &&
      !ts.isCallExpression(node.parent) &&
      !ts.isTaggedTemplateExpression(node.parent)
    ) {
      const key = message(node);
      if (visible(key)) {
        terms.add(key);
        if (inFunction) {
          const args = [];
          if (ts.isTemplateExpression(node)) {
            for (const { expression } of node.templateSpans) {
              const index = edits.length;
              visit(expression, dictionary, true);
              args.push(
                "(" + render(expression.getStart(), expression.end, edits.splice(index)) + ")",
              );
            }
          }
          edits.push([
            node.getStart(),
            node.end,
            "pacText(" + [JSON.stringify(key), ...args].join(", ") + ")",
          ]);
        }
        return;
      }
    }
    ts.forEachChild(node, (child) => visit(child, english, inFunction || ts.isFunctionLike(node)));
  }
  function render(start, end, changes) {
    let result = "";
    for (const [from, to, replacement] of changes) {
      if (from < start || to > end) throw new Error("Overlapping UI edits in " + file);
      result += code.slice(start, from) + replacement;
      start = to;
    }
    return result + code.slice(start, end);
  }
  visit(src, file === "shared/template-media-errors.ts");
  if (edits.length && !extract) {
    const out = render(0, code.length, edits);
    const inject = code.includes("import { pacText }")
      ? ""
      : 'import { pacText } from "' + helper + '";\n';
    changes.set(file, inject + out);
  }
}

for (const file of readdirSync(root, { recursive: true }).sort()) {
  if (/\.tsx?$/.test(file) && !/(?:\.test|\.d|pac-locale|\/locale)\.ts/.test(file))
    rewrite(join(root, file));
}
for (const file of [
  "shared/node-validation.ts",
  "shared/storage.ts",
  "shared/template-media-errors.ts",
])
  rewrite(file);
terms.add(JSON.parse(readFileSync("shared/pac-copy.json", "utf8")).unavailableCliModel.en);
for (const key of [
  "text reasoning",
  "generation or edit",
  "reference video",
  "no video input",
  "native audio",
  "5s minimum",
  "medium",
  "generate",
  "standard",
])
  terms.add(key);
function checkCatalogs() {
  const directory = join(root, "i18n/pac");
  for (const locale of [
    "de-DE",
    "es-ES",
    "fr-FR",
    "ja-JP",
    "ko-KR",
    "pl-PL",
    "pt-BR",
    "ru-RU",
    "sv-SE",
  ]) {
    const messages = JSON.parse(readFileSync(join(directory, locale + ".json"), "utf8"));
    // Every English fallback (including intentional names and abbreviations)
    // is represented explicitly. Fail when a change to the pinned source needs review.
    for (const source of terms) {
      const value = messages[source];
      if (
        !Object.hasOwn(messages, source) ||
        typeof value !== "string" ||
        !value.trim() ||
        slots(source) !== slots(value) ||
        value.includes("\uFFFD")
      ) {
        throw new Error("Missing or invalid " + locale + " translation: " + source);
      }
    }
    for (const source of Object.keys(messages)) {
      if (!terms.has(source)) throw new Error("Obsolete " + locale + " translation: " + source);
    }
  }
}

if (extract) {
  console.log(JSON.stringify([...terms].sort()));
} else {
  checkCatalogs();
  for (const [file, content] of changes) writeFileSync(file, content);
}
