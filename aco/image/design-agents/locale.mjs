import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";

import { libraryEdits } from "./library.mjs";

// Open Design 0.27.1. Keep the app's own i18n provider, including live language
// changes, regional aliases and RTL handling, for the PAC controls as well.
export const localeChunk = "02nkmzdgsd.9j.js";

function read(name) {
  return JSON.parse(NodeFS.readFileSync(new URL(name, import.meta.url), "utf8"));
}

// Embedded in the browser chunk. Project routes can drop the launch query.
function launchLanguage(resolveTag) {
  if (typeof window === "undefined") return null;
  const key = "open-design:pac-launch-language";
  const tag = new URLSearchParams(window.location.search).get("pac_lang");
  const requested = tag && resolveTag([tag.replaceAll("_", "-")]);
  try {
    if (requested) window.sessionStorage.setItem(key, requested);
    const previous = window.sessionStorage.getItem(key);
    return previous && resolveTag([previous]);
  } catch {
    return requested;
  }
}

export function patchLocales(source) {
  const controls = read("controls.json");
  const translations = read("translations.json");
  const messages = Object.fromEntries(
    Object.entries(controls).map(([locale, copy]) => [
      locale,
      { ...translations[locale], ...copy },
    ]),
  );
  const manual = "if(a===D&&i&&C.includes(i))return i;";
  const changes = [
    ['"uk","tr","th","it"]', '"uk","tr","th","it","sv"]'],
    ['it:"Italiano"}', 'it:"Italiano",sv:"Svenska"}'],
    [
      'D="manual";function z(e)',
      'D="manual";for(const [lang,copy] of Object.entries(' +
        JSON.stringify(messages) +
        "))T[lang]={...T[lang],...copy};function z(e)",
    ],
    // A launch hint belongs to this window. Never store it as a manual
    // preference or override a language the user selected inside Open Design.
    [manual, manual + "{const lang=(" + launchLanguage.toString() + ")(z);if(lang)return lang}"],
  ];
  for (const [marker, replacement] of changes) {
    if (!source.includes(marker)) throw Error("Unsupported Open Design locales " + marker);
    source = source.replace(marker, () => replacement);
  }
  return source;
}

// These components in 0.27.1 render literal JSX labels. Keys are in source
// order within each component. Never search/replace user content, API values,
// or DOM text. Use a hook at the top of the component so a language change
// re-renders the labels, including titles, tooltips and accessible names.
const viewLabels = {
  pu: "designSystem",
  fC: "displayTypeface bodyTypeface monoTypeface",
  yX: "designSystem",
  vq: "importFromFigma importHeading close uploadFig figmaURL dropFileStart dropFileEnd browse decodeLocally figmaConnectorHint figmaNotes cancel decoding importBuild importBuild",
  vV: "imported assetsOnly nodes pages frames components colors fonts assets colorTokens importReady",
  IT: "anErrorWasThrown",
  MN: "whatItProduces exampleOutputs openThisExampleInANewTab open",
  Mq: "authorAvatar",
  Nd: "closeEsc skillLoadError skillUnavailable overview triggers examplePrompt",
  Tl: "remix",
  EH: "testActivity testActivity selectATestActivity testTimeRealtime loading",
  EK: "testCampaign campaign",
  E2: "campaign",
  LK: "noMatchingModels noMatchingModels",
  Dn: "signedInWithX supergrokSubscriptionTokenExpires closeXTabs connectedToX waitingForAuthorization xWaitStart signedIn xWaitEnd notSignedIn xSignInHint headsUp xWarningStart xChineseError xWarning xWarningDetails xSignedIn xWarningEnd xRefreshCredentials connecting reconnect disconnecting disconnect openingBrowser signInWithX checking refreshStatus cancel browserTabDidnTOpen xOpenLink xEnterCode pasteAuthCodeFromXAI pasteAuthCodeFromXAI submitting submitCode grantedScopes",
  Rx: "connectorProvider",
  HG: "settingsSections imageVideoAudio alloyDefault",
  Ot: "source type category",
  Oa: "collapse expand userImportedSkill user",
  On: "searchTheWebSummarize whatDoesThisSkillDoWhenShouldTheAgentReachForIt skillExample",
  OD: "scrollProjectTypesLeft scrollProjectTypesRight betaFeature beta",
  OR: "targetPlatforms pickAPlatform targetPlatforms",
  OJ: "deleteTemplate",
  O3: "configured integrated unsupported",
  O9: "close closeEsc creatingProject",
  Bk: "closeAvailablePluginDetails close about noDescriptionProvided installed bundledPlugin catalog source catalog catalogURL license publisher homepage metadata tags close",
  Y3: "solving",
  Y6: "noActivePluginContext",
  Y8: "trust",
  eeN: "sketchPreview sketchPreview",
  eaF: "pluginFolders dismiss pluginFiles sending addToMyPlugins sending publishRepo sending",
  ea4: "size color bg font line",
  ea8: "annotation moveCommentBox moveCommentBox",
  eik: "removeButton refine loveThis",
  elm: "ancestorStart ancestorNo ancestorEdit ancestorEnd spacingShape saving saved saveToSource",
  elT: "viewMode deckNavigation closeInspectHint closeInspectHint present present image template",
  ece: "brandFontFilesMissing fontFallback addBrandFontFiles keepSubstitutes",
  edr: "dismiss",
  epW: "workspaceTabs openWorkspaces",
  ep8: "addFilesHint addFiles browse addFilesTypes stagedAssets emptyFile noInlinePreviewForThisFileType closePreview",
  ep7: "startFromABrand close",
  egn: "designSystemName designASystemInMinutes designIntro steps minutesThree designDeliverables",
  egi: "yourDesignSystem palette typeScale componentExamples primary ghost",
  egf: "color primaryColor background foreground",
};

export function patchViews(source) {
  // The component names and the order of repeated strings are build-specific.
  if (
    NodeCrypto.createHash("sha256").update(source).digest("hex") !==
    "4f8b7b33f2bb5bc1d84f301f21b7e1369351ffb04ad8a21a8bbdab51f2640531"
  ) {
    throw Error("Unsupported Open Design UI chunk");
  }
  const english = read("translations.json").en;
  const edits = libraryEdits(source, read("library.json"));
  presentationEdits(source, edits);
  // Keep the module reference outside functions with their own local M.
  const moduleStart = source.indexOf("var M=e.i(26236),N=e.i(");
  edits.push([moduleStart, moduleStart, "function usePacLabel(){return (0,M.useT)()}"]);
  for (const [name, labels] of Object.entries(viewLabels)) {
    const signature =
      name === "LK" ? "let LK=(0,z.forwardRef)(function(" : "function " + name + "(";
    const start = source.indexOf(signature);
    let cursor = source.indexOf("){", start) + 2;
    edits.push([cursor, cursor, "const pacText=usePacLabel();"]);
    for (const id of labels.split(" ")) {
      const key = "pac.ui." + id;
      const literal = JSON.stringify(english[key]);
      const position = source.indexOf(literal, cursor);
      if (!literal || position < 0) throw Error("Missing Open Design label " + key);
      cursor = position + literal.length;
      edits.push([position, cursor, "pacText(" + JSON.stringify(key) + ")"]);
    }
  }

  let offset = 0;
  const pieces = [];
  for (const [start, end, text] of edits.sort(([a], [b]) => a - b)) {
    if (start < offset) throw Error("Invalid Open Design label position");
    pieces.push(source.slice(offset, start), text);
    offset = end;
  }
  pieces.push(source.slice(offset));
  // r6 already has the current translator in v. Preserve its formatted count.
  return pieces
    .join("")
    .replaceAll(
      "`GitHub \\xb7 ${null==ek?aE:aH(ek)} stars`",
      'v("pac.ui.githubStars",{count:null==ek?aE:aH(ek)})',
    );
}

// Localize only the selectable cards. The original style values, English
// metadata and URLs must survive answer serialization unchanged.
export function styleLabels(styles, t) {
  return styles.map((style) => {
    const key = "pac.help.style." + style.value;
    const title = t(key + ".title");
    return {
      ...style,
      title,
      description: t(key + ".description"),
      preview: { ...style.preview, alt: t("pac.help.stylePreview", { title }) },
    };
  });
}

function presentationEdits(source, edits) {
  function mark(literal, replacement, expected = 1) {
    let hits = 0;
    for (
      let at = source.indexOf(literal);
      at >= 0;
      at = source.indexOf(literal, at + literal.length)
    ) {
      edits.push([at, at + literal.length, replacement]);
      hits++;
    }
    if (hits !== expected) throw Error("Unexpected Open Design marker " + literal);
  }

  // The CLI and API setup headings share a fixed-width action group. Let it
  // wrap as a unit when translated labels would push the test button offscreen.
  const setupHead = 'className:"onboarding-view__setup-head",children:[(0,S.jsxs)("div",{';
  mark(
    setupHead,
    'className:"onboarding-view__setup-head",style:{flexWrap:"wrap"},children:[(0,S.jsxs)("div",{style:{flex:"1 1 8rem",overflowWrap:"anywhere"},',
    2,
  );
  const actions = 'className:"onboarding-view__setup-head-actions",';
  mark(actions, actions + 'style:{maxWidth:"100%",marginInlineStart:"auto"},', 2);

  // Pass the current translator down to the PDF fallback outside React.
  mark("function hW(e,t,a){", "function hW(e,t,a,pacTranslate){");
  mark("hW(V,Q,{deck:W})", "hW(V,Q,{deck:W},y)");
  mark("hW(i,n,{deck:r,onProgress:eK})", "hW(i,n,{deck:r,onProgress:eK},ej)");
  mark('hW(e6??"",mH,{deck:mq,onProgress:eK})', 'hW(e6??"",mH,{deck:mq,onProgress:eK},ej)');
  mark(
    'alert("Print failed. Please try Export PDF again or use the browser version.")',
    'alert(pacTranslate("pac.help.printFailed"))',
    2,
  );
  mark(
    "alert('Popup blocked! Click the popup-blocked icon in your browser address bar (or browser menu), choose \"Always allow pop-ups\" for this site, then retry Export PDF.')",
    'alert(pacTranslate("pac.help.popupBlocked"))',
  );
  mark(
    '"kicker",children:"IMAGE"}),(0,S.jsx)("h2",{id:ea,',
    '"kicker",children:h("homeHero.chip.image")}),(0,S.jsx)("h2",{id:ea,',
  );

  // A selected CLI's environment key and its value are never localized.
  mark(
    "placeholder:e.placeholder,spellCheck:!1,autoComplete:",
    'placeholder:e.placeholder==="Paste CLI API key"?D("pac.help.pasteCliKey"):e.placeholder.startsWith("Paste ")?D("pac.help.pasteKey",{key:e.envKey}):e.placeholder,spellCheck:!1,autoComplete:',
  );

  const browser = 'td?w("chat.designToolbox.context.browser"):to';
  mark('td?"Browser":to', browser, 3);
  mark("[tu,I,td,to,r,o]", "[tu,I,td,to,r,o,w]");
  mark("[I,td,c,ts,to]", "[I,td,c,ts,to,w]");
  mark("eco(a.context.kind)", "eco(a.context.kind,o)");
  mark("eco(i.context.kind)", "eco(i.context.kind,o)");
  const contexts = {
    browser: "browser",
    "design-files": "designFiles",
    "design-system": "designSystem",
    folder: "folder",
    terminal: "terminal",
    "side-chat": "sideChat",
    "live-artifact": "liveArtifact",
  };
  const contextStart = source.indexOf("function eco(e){switch(e){");
  const contextEnd = source.indexOf("}}", contextStart) + 2;
  const context =
    'function eco(e,t){if(e==="project")return t("pac.help.project");' +
    'if(e==="local-code")return t("pac.help.localCode");' +
    'return t("chat.designToolbox.context."+(' +
    JSON.stringify(contexts) +
    '[e]??"file"))}';
  edits.push([contextStart, contextEnd, context]);

  // Keep filenames, link URLs, code samples and arbitrary artwork unmodified.
  const asset = 'A("pac.help.asset."+e.kind)';
  mark("Y({url:e.url,label:e.label})", "Y({url:e.url,label:" + asset + "})", 2);
  mark("sandbox:f_,title:e.label", "sandbox:f_,title:" + asset);
  mark("default.assetName,children:e.label", "default.assetName,children:" + asset);
  mark("function eeW({kind:e}){", "function eeW({kind:e}){const pacKind=usePacLabel();");
  mark(
    '"image"===a?"IMG":"sketch"===a?"SKETCH":"video"===a?"VIDEO"',
    '"image"===a?pacKind("homeHero.chip.image"):"sketch"===a?pacKind("pac.help.sketch"):"video"===a?pacKind("homeHero.chip.video")',
  );
  mark(
    '"document"===a?"DOC":"FILE"',
    '"document"===a?"DOC":pacKind("chat.designToolbox.context.file")',
  );
  mark(
    '"folder","aria-hidden":!0,children:"DIR"',
    '"folder","aria-hidden":!0,children:pacText("pac.help.directory")',
  );

  mark("function JY(e){", styleLabels.toString() + "\nfunction JY(e){");
  mark("i=m&&n?JY(m):null", "i=m&&n?styleLabels(JY(m),h):null");
  const title =
    'e.id==="discovery"&&e.title==="A few quick questions"?h("pac.help.questions"):e.title';
  mark(
    '"question-form-title",title:e.title,children:e.title',
    '"question-form-title",title:' + title + ",children:" + title,
  );

  // The sample prompts come from built-in lists. Do not translate previously
  // typed input or a saved project when the interface language changes.
  mark(
    "function wp(e,t){let a=wm[e];return a?.[t]}",
    "function wp(e,t){return wm[e]?.[t]??pf(t)?.examples?.[e]}",
  );
  mark(
    'text:e.prompt,chipId:"project"',
    'text:["image","video","audio"].includes(tn?.kind)?tq("pac.help.example."+(tn.kind==="video"&&tn.videoModel==="hyperframes-html"?"motion":tn.kind)+"."+t):e.prompt,chipId:"project"',
  );
}
