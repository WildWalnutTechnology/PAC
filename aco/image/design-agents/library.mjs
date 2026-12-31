// Open Design ships a separate library of localized metadata. Its stock picker
// still renders the raw English records. Localize the display and search only.
// These functions also run in the browser, so they must be self-contained.
export function mergeLibrary(library, extra) {
  for (const [locale, groups] of Object.entries(extra)) {
    const target = (library[locale] ??= {});
    for (const [group, entries] of Object.entries(groups)) {
      const section = (target[group] ??= {});
      for (const [id, value] of Object.entries(entries)) {
        section[id] = typeof value === "string" ? value : { ...section[id], ...value };
      }
    }
  }
}

export function libraryLabels(copy = {}) {
  const builtin = (item) => item.source !== "user" && !item.isEditable;
  const category = (name) => copy.designSystemCategories?.[name] ?? name;
  const design = (item) => {
    if (!builtin(item)) return item.summary || item.category || "";
    return copy.designSystemSummaries?.[item.id] || item.summary || category(item.category) || "";
  };
  const template = (item) => builtin(item) && copy.promptTemplateCopy?.[item.id];
  const title = (item) => template(item)?.title || item.title;
  const kind = (item) =>
    (builtin(item) && copy.promptTemplateCategories?.[item.category]) || item.category;
  const summary = (item) => template(item)?.summary || item.summary;
  return {
    category,
    design,
    title,
    kind,
    summary,
    skill(item, field) {
      return builtin(item) ? copy.skillCopy?.[item.id]?.[field] : undefined;
    },
    matchDesign(item, query) {
      return [design(item), category(item.category)].join(" ").toLowerCase().includes(query);
    },
    matchTemplate(item, query) {
      const tags = item.tags?.map((tag) => copy.promptTemplateTags?.[tag] ?? tag) ?? [];
      return [title(item), summary(item), kind(item), ...tags]
        .join(" ")
        .toLowerCase()
        .includes(query);
    },
  };
}

// Called only after the UI chunk version has been checked. Anchor each edit in
// its component to avoid changing identically named fields on API objects.
export function libraryEdits(source, extra) {
  const edits = [];
  function replace(name, pairs, hook = true) {
    const start = source.indexOf("function " + name + "(");
    if (start < 0) throw Error("Missing Open Design library component " + name);
    let cursor = source.indexOf("){", start) + 2;
    if (hook) edits.push([cursor, cursor, "const pacLibrary=usePacLibrary();"]);
    for (const [marker, replacement] of pairs) {
      const at = source.indexOf(marker, cursor);
      if (at < 0) throw Error("Missing Open Design library label " + name + ": " + marker);
      cursor = at + marker.length;
      edits.push([at, cursor, replacement]);
    }
  }

  const prefix = source.indexOf("function pg(e){return{skills:");
  edits.push([
    prefix,
    prefix,
    [
      libraryLabels.toString(),
      "function usePacLibrary(){let e=(0,M.useI18n)().locale;return (0,z.useMemo)(()=>libraryLabels(pf(e)),[e])}",
      "(" + mergeLibrary.toString() + ")(pp," + JSON.stringify(extra) + ");",
    ].join("\n"),
  ]);

  // Prefer an explicit translation provided by the app or the skill. For
  // zh-TW try the local translation before falling back to zh-CN.
  replace(
    "pv",
    [
      [
        "pk(e,t.displayName)",
        't.displayName?.[e]??libraryLabels(pf(e)).skill(t,"name")??pk(e,t.displayName)',
      ],
    ],
    false,
  );
  for (const [fn, field] of [
    ["pb", "examplePrompt"],
    ["pw", "description"],
  ]) {
    replace(
      fn,
      [
        ["pk(e,t." + field + "I18n,{includeEnglishFallback:!1})", "t." + field + "I18n?.[e]"],
        ["pf(e)?.skillCopy[t.id]?." + field, 'libraryLabels(pf(e)).skill(t,"' + field + '")'],
      ],
      false,
    );
  }
  replace("px", [["pf(e)?.designSystemSummaries[t.id]", "libraryLabels(pf(e)).design(t)"]], false);
  replace(
    "pj",
    [["pf(e)?.designSystemCategories[t]??t", "libraryLabels(pf(e)).category(t)"]],
    false,
  );
  replace("bz", [["subtitle:e.summary||e.category", "subtitle:pacLibrary.design(e)"]]);
  replace("DT", [
    ["!e||!!t.title", "!e||pacLibrary.matchDesign(t,e)||!!t.title"],
    ["[s,u,Y,c,F]", "[s,u,Y,c,F,pacLibrary]"],
    [
      'i("settings.designSystemsAllCategories"):e',
      'i("settings.designSystemsAllCategories"):pacLibrary.category(e)',
    ],
    [
      '"library-group-title",children:[e,',
      '"library-group-title",children:[pacLibrary.category(e),',
    ],
    [
      '"library-ds-summary",children:e.summary',
      '"library-ds-summary",children:pacLibrary.design(e)',
    ],
  ]);
  replace("OQ", [
    ["x.filter(t=>t.title", "x.filter(t=>pacLibrary.matchDesign(t,e)||t.title"],
    ["[x,d]", "[x,d,pacLibrary]"],
    ["P.category||", "pacLibrary.category(P.category)||"],
    ['subtitle:e.summary||e.category||""', "subtitle:pacLibrary.design(e)"],
  ]);
  replace("OW", [
    ["y.filter(t=>t.title", "y.filter(t=>pacLibrary.matchTemplate(t,e)||t.title"],
    ["[y,s]", "[y,s,pacLibrary]"],
    ["a?.summary.title", "(a?pacLibrary.title(a.summary):void 0)"],
    [
      "a.summary.category||a.summary.summary",
      "pacLibrary.kind(a.summary)||pacLibrary.summary(a.summary)",
    ],
    [
      '"ds-picker-item-title",children:[e.title,',
      '"ds-picker-item-title",children:[pacLibrary.title(e),',
    ],
    [
      '"ds-picker-item-sub",children:e.summary||e.category',
      '"ds-picker-item-sub",children:pacLibrary.summary(e)||pacLibrary.kind(e)',
    ],
  ]);
  return edits;
}
