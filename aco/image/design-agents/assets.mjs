import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";
import * as NodeStreamPromises from "node:stream/promises";
import { mediaProfile } from "./media.mjs";
import { localeChunk, patchLocales, patchViews } from "./locale.mjs";
import { patchPicker } from "./picker.mjs";

export const imageModel = {
  id: "pac-router",
  label: "PAC Router",
  hint: "GPT Image 2.6 Flare",
  provider: "pac-router",
  caps: ["t2i", "i2i"],
  default: true,
};
export const videoModel = {
  id: "pac-router-video",
  label: "PAC Router",
  hint: "HappyWan · 720p",
  provider: "pac-router",
  caps: ["t2v", "i2v"],
  default: true,
};

// A run can narrow the choice but must never silently switch a selected model.
export function selectedMediaModel(metadata, policy, surface) {
  const allowed = policy?.allowedModels;
  const preferred = surface === "video" ? videoModel.id : imageModel.id;
  const model =
    metadata?.[surface + "Model"] ||
    (allowed?.length === 1 && policy.allowedSurfaces?.length === 1 ? allowed[0] : preferred);
  if (
    policy?.mode !== "enabled" ||
    (policy.allowedSurfaces && !policy.allowedSurfaces.includes(surface)) ||
    (allowed && !allowed.includes(model))
  )
    return "";
  return model;
}

export const imageProvider = {
  id: "pac-router",
  label: "PAC Router",
  hint: "PAC Router",
  integrated: true,
  credentialsRequired: false,
  settingsVisible: false,
};

// Only the bundled catalogue's public image hosts. No arbitrary URL proxy,
// redirects, forwarded request headers, cookies, or executable responses.
const streamHost = "customer-qs6wnyfuv0gcybzj.cloudflarestream.com";
const sources = new Map([
  [streamHost, "/"],
  ["repo-assets.open-design.ai", "/"],
  ["cms-assets.youmind.com", "/media/"],
  ["raw.githubusercontent.com", "/nexu-io/open-design/main/"],
  ["pbs.twimg.com", "/media/"],
  ["static.heygen.ai", "/"],
  ["cdn.jsdelivr.net", "/gh/nexu-io/open-design"],
  ["d8j0ntlcm91z4.cloudfront.net", "/"],
]);

export function previewUrl(value) {
  const url = new URL(value);
  const prefix = sources.get(url.hostname);
  if (
    !prefix ||
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    (url.hostname === streamHost &&
      (url.search || !/^\/[a-f0-9]{32}\/thumbnails\/thumbnail\.jpg$/.test(url.pathname))) ||
    !url.pathname.startsWith(prefix) ||
    !/\.(png|webp|avif|gif|jpe?g)$/i.test(url.pathname)
  )
    return null;
  return url;
}

// Capture before React replaces a failed preview with an empty tile. The
// retry stays on this app's authenticated origin and cannot loop.
function retryPreview(origins) {
  if (window.__pacPreviewRetry) return;
  window.__pacPreviewRetry = true;
  window.addEventListener(
    "error",
    (event) => {
      const img = event.target;
      if (!(img instanceof HTMLImageElement)) return;
      const src = img.currentSrc || img.src;
      if (!origins.some((host) => src.startsWith("https://" + host + "/"))) return;
      event.stopImmediatePropagation();
      img.removeAttribute("srcset");
      img.src = "/api/pac-preview?url=" + encodeURIComponent(src);
    },
    true,
  );
}

// The home composer and the full project form are separate entry points.
// Keep the current choice local to the composer. No credentials or original
// media bytes are ever serialized into the patched client bundle.
export function homeMediaChoice(kind, models, choices, files = []) {
  if (kind !== "image" && kind !== "video") return null;
  const list = (kind === "video" ? models.VIDEO_MODELS : models.IMAGE_MODELS).filter(
    (m) => m.provider === "pac-router" && m.pac,
  );
  const state = choices[kind] ?? {};
  const selected = state.model ? list.find((m) => m.id === state.model) : list[0];
  if (!selected) return { kind, list };
  const { ratios, modes } = selected.pac;
  const mode = modes.includes(state.mode) ? state.mode : "";
  const count = (re) => files.filter((f) => re.test(f?.file?.name ?? f?.name ?? f)).length;
  const profile = mediaProfile(
    selected.pac,
    mode,
    count(/\.(png|jpe?g|webp|gif)$/i),
    count(/\.(mp4|mov|webm)$/i),
    count(/\.(mp3|wav|m4a|aac|ogg|flac)$/i),
  );
  const { sizes, times } = profile;
  const final = mode === "draft-to-video";
  const audio = selected.pac.sound && !final ? state.audio : undefined;
  const choose = (options, value, preferred) =>
    options.includes(value) ? value : options.includes(preferred) ? preferred : options[0];
  const aspect = choose(ratios, state.aspect, kind === "video" ? "16:9" : "1:1");
  const length = choose(times, state.length, 5);
  const resolution = choose(sizes, state.resolution, kind === "video" ? "720p" : "1K");
  const draft = selected.pac.draft && resolution === "480p" && state.draft ? true : undefined;
  const draftId = final ? state.draftId : undefined;
  const meta = {
    [kind + "Model"]: selected.id,
    [kind + "Aspect"]: aspect,
    ...(kind === "video" && { videoLength: length }),
    pacMedia: { mode, resolution, audio, draft, draftId },
  };
  return { kind, list, selected, meta, aspect, length, times, mode, resolution, audio, profile };
}

export function homeMediaPicker(jsx, t, choice, setChoices) {
  if (!choice) return null;
  const { kind, list, selected, aspect, length, times, mode, profile } = choice;
  if (!selected)
    return jsx.jsx("span", {
      role: "status",
      children: t("pac.unavailable"),
    });
  const update = (change) =>
    setChoices((prev) => ({
      ...prev,
      [kind]: { model: selected.id, aspect, length, ...choice.meta.pacMedia, ...change },
    }));
  const field = (label, value, options, onChange) =>
    jsx.jsx(
      "select",
      {
        "aria-label": label,
        title: label,
        value,
        onChange: (e) => onChange(e.target.value),
        style: {
          backgroundColor: "color-mix(in srgb, currentColor 5%, transparent)",
          color: "inherit",
          font: "inherit",
          border: 0,
          borderRadius: 14,
          padding: "3px 23px 3px 10px",
          cursor: "pointer",
          backgroundPosition: "right 7px center",
          width: "auto",
          fieldSizing: "content",
          minWidth: 0,
          maxWidth: 248,
          minHeight: 28,
        },
        children: options.map(([id, text]) => jsx.jsx("option", { value: id, children: text }, id)),
      },
      label,
    );
  const video = kind === "video";
  const ratios = selected.pac.ratios;
  return jsx.jsxs("div", {
    "data-testid": "pac-home-media",
    style: {
      display: "flex",
      alignItems: "center",
      flexWrap: "wrap",
      gap: 6,
      fontSize: 12,
      padding: "3px 2px",
    },
    children: [
      field(
        t("pac.model"),
        selected.id,
        list.map((m) => [m.id, m.label]),
        (model) =>
          update({
            model,
            mode: "",
            resolution: undefined,
            audio: undefined,
            draftId: undefined,
            draft: undefined,
          }),
      ),
      ratios.length > 1 &&
        mode !== "upscale" &&
        !profile.derivedAspect &&
        field(
          t("pac.aspect"),
          aspect,
          ratios.map((r) => [r, r === "adaptive" ? t("pac.auto") : r]),
          (aspect) => update({ aspect }),
        ),
      video &&
        times.length > 0 &&
        !profile.derivedTime &&
        field(
          t("pac.duration"),
          length,
          times.map((n) => [n, t("pac.seconds", { count: n })]),
          (value) => update({ length: Number(value) }),
        ),
      pacFields(jsx, t, selected.pac, choice.meta.pacMedia, update, field, profile),
    ],
  });
}

// Render inside the pinned client's existing React form. Keep the selected
// mode and resolution in project metadata so follow-up turns retain them.
function pacFields(jsx, t, model, setup, setSetup, field, profile) {
  if (!model) return null;
  const next = (key, value) => {
    const next = { ...setup, [key]: value };
    if (key === "audio") next.audio = value === "" ? undefined : value === "on";
    if (key === "mode") {
      if (!mediaProfile(model, value).sizes.includes(next.resolution)) next.resolution = undefined;
      if (value === "draft-to-video") next.audio = undefined;
      next.draftId = undefined;
    }
    if (key === "draft") next.draft = value === "draft" ? true : undefined;
    if (next.resolution !== "480p") next.draft = undefined;
    setSetup(next);
  };
  const options = (key, label, items, value) =>
    field
      ? field(label, value, items, (v) => next(key, v))
      : jsx.jsx(
          "label",
          {
            className: "newproj-label",
            children: [
              jsx.jsx("span", { children: label }),
              jsx.jsx("select", {
                value,
                onChange: (e) => next(key, e.target.value),
                children: items.map(([id, name]) =>
                  jsx.jsx("option", { value: id, children: name }, id),
                ),
              }),
            ],
          },
          key,
        );
  const modes = [
    ["", t("pac.auto")],
    ["upscale", t("pac.upscale")],
    ["first-last-frame", t("pac.frames")],
    ["reference-to-video", t("pac.reference")],
    ["video-to-video", t("pac.editing")],
    ["video-extend", t("pac.extend")],
    ["draft-to-video", t("pac.finish")],
  ].filter(([id]) => !id || model.modes.includes(id));
  const { sizes } = profile ?? mediaProfile(model, setup.mode);
  const final = setup.mode === "draft-to-video";
  const draftLabel = t("pac.paste");
  const fallback = sizes.find((r) => r === "720p" || r === "1K") || sizes[0];
  return [
    modes.length > 1 && options("mode", t("pac.mode"), modes, setup.mode || ""),
    sizes.length > 0 &&
      options(
        "resolution",
        t("pac.resolution"),
        sizes.map((r) => [r, r]),
        sizes.includes(setup.resolution) ? setup.resolution : fallback,
      ),
    model.draft &&
      setup.resolution === "480p" &&
      options(
        "draft",
        t("pac.output"),
        [
          ["", t("pac.regular")],
          ["draft", t("pac.draft")],
        ],
        setup.draft ? "draft" : "",
      ),
    final &&
      jsx.jsx(
        "input",
        {
          "aria-label": draftLabel,
          placeholder: draftLabel,
          value: setup.draftId ?? "",
          maxLength: 160,
          spellCheck: false,
          style: {
            color: "inherit",
            font: "inherit",
            background: "transparent",
            border: "1px solid currentColor",
            borderRadius: 8,
            padding: "5px 9px",
          },
          onChange: (e) => next("draftId", e.target.value.trim()),
        },
        "draftId",
      ),
    final &&
      jsx.jsx(
        "span",
        {
          children: t("pac.billed"),
        },
        "draftInfo",
      ),
    model.sound &&
      !final &&
      options(
        "audio",
        t("pac.audio"),
        [
          ["", t("pac.defaultSound")],
          ["on", t("pac.withSound")],
          ["off", t("pac.silent")],
        ],
        setup.audio === true ? "on" : setup.audio === false ? "off" : "",
      ),
  ];
}

// The original segmented control has artwork and titles for five fixed
// ratios. Other model-specific ratios (including "adaptive") need a select.
export function pacAspectOptions(jsx, t, label, value, onChange, ratios) {
  const titles = {
    "1:1": t("pac.square"),
    "16:9": t("pac.landscape"),
    "9:16": t("pac.portrait"),
    "4:3": t("pac.wide"),
    "3:4": t("pac.tall"),
  };
  if (ratios.every((r) => Object.hasOwn(titles, r))) return { titles };
  return {
    select: jsx.jsxs("label", {
      className: "newproj-label",
      children: [
        jsx.jsx("span", { children: label }),
        jsx.jsx("select", {
          value,
          onChange: (e) => onChange(e.target.value),
          children: ratios.map((r) =>
            jsx.jsx("option", { value: r, children: r === "adaptive" ? t("pac.auto") : r }, r),
          ),
        }),
      ],
    }),
  };
}

function patchOptions(source) {
  // The pinned upstream defaults to five seconds even for a four/six/eight
  // second model. Reset incompatible selections when changing models.
  const changes = [
    ['pi:"Inflection chat CLI"', 'pi:"Pi coding agent"'],
    [
      "[ez,eP]=(0,z.useState)(null),eI=(0,z.useRef)(null),eA=(0,z.useRef)(null)",
      "[ez,eP]=(0,z.useState)(null),[pacChoices,setPacChoices]=(0,z.useState)({}),eI=(0,z.useRef)(null),eA=(0,z.useRef)(null)",
    ],
    [
      "tw=(0,z.useRef)({prompt:tn,stagedFiles:eK})",
      "pacPick=homeMediaChoice(ez?.mediaSurface??Mn(ez?.chipId),mO,pacChoices,eK),tw=(0,z.useRef)({prompt:tn,stagedFiles:eK})",
    ],
    [
      "activeChipId:ez?.chipId??null,activePrototypeSubtypeId:",
      "pacControls:homeMediaPicker(S,O,pacPick,setPacChoices),activeChipId:ez?.chipId??null,activePrototypeSubtypeId:",
    ],
    // A delayed prompt focus after selecting Video can otherwise paste a
    // draft ID into the prompt if the user has already entered a PAC field.
    [
      "requestAnimationFrame(()=>{tB.current?.focusEnd()})",
      "requestAnimationFrame(()=>{if(!document.activeElement?.closest('[data-testid=\"pac-home-media\"]'))tB.current?.focusEnd()})",
    ],
    ["activeChipId:g,onClearActivePlugin:h", "pacControls,activeChipId:g,onClearActivePlugin:h"],
    [
      '(0,S.jsxs)("div",{className:"home-hero__input-foot"',
      'pacControls,(0,S.jsxs)("div",{className:"home-hero__input-foot"',
    ],
    [
      "projectKind:h,projectMetadata:f,designSystemId:e1",
      "projectKind:h,projectMetadata:pacPick?.kind===h&&pacPick.meta?{...f,...pacPick.meta}:f,designSystemId:e1",
    ],
    [
      "[eb,ew]=(0,z.useState)(mO.DEFAULT_IMAGE_MODEL)",
      "[pacImage,setPacImage]=(0,z.useState)({}),[pacVideo,setPacVideo]=(0,z.useState)({}),[eb,ew]=(0,z.useState)(mO.DEFAULT_IMAGE_MODEL)",
    ],
    [
      '[eA,eM]=(0,z.useState)(5),[eN,eT]=(0,z.useState)("speech")',
      '[eA,eM]=(0,z.useState)(pacLength(mO.DEFAULT_VIDEO_MODEL,5)),[eN,eT]=(0,z.useState)("speech")',
    ],
    [
      "imageAspect:ex,mediaProviders:u,onImageModel:ew",
      "imageAspect:ex,settings:pacImage,setSettings:setPacImage,mediaProviders:u,onImageModel:e=>{ew(e);setPacImage({});ej(pacRatio(e,ex))}",
    ],
    [
      "videoLength:eA,mediaProviders:u,onVideoModel:function(e){eS(e),ez(!0)}",
      "videoLength:eA,settings:pacVideo,setSettings:setPacVideo,mediaProviders:u,onVideoModel:function(e){eS(e);ez(!0);setPacVideo({});eI(pacRatio(e,eP));eM(pacLength(e,eA))}",
    ],
    ["imageAspect:ex,videoModel:e_", "imageAspect:ex,pacImage,pacVideo,videoModel:e_"],
    ["imageAspect:e.imageAspect,...O6", "imageAspect:e.imageAspect,pacMedia:e.pacImage,...O6"],
    ["videoLength:e.videoLength,...O6", "videoLength:e.videoLength,pacMedia:e.pacVideo,...O6"],
    [
      "function O1(e){let t=(0,M.useT)(),",
      [mediaProfile, homeMediaChoice, homeMediaPicker, pacFields, pacAspectOptions].join("\n") +
        `
      function pacModel(id){return [...mO.IMAGE_MODELS,...mO.VIDEO_MODELS].find(m=>m.id===id)?.pac}
      function pacLength(id,v){const a=pacModel(id)?.durations??mO.VIDEO_LENGTHS_SEC;return a.includes(v)?v:a.includes(5)?5:a[0]}
      function pacRatio(id,v){const a=pacModel(id)?.ratios??mO.MEDIA_ASPECTS;return a.includes(v)?v:a[0]}
      function O1(e){let t=(0,M.useT)(),model=pacModel(e.videoModel||e.imageModel),times=model&&mediaProfile(model,e.settings?.mode).times,fields=pacFields(S,t,model,e.settings,s=>{e.setSettings(s);const t=mediaProfile(model,s.mode).times;if(e.onVideoLength&&t.length&&!t.includes(e.videoLength))e.onVideoLength(t[0])}),`,
    ],
    [
      "value:e.imageAspect,onChange:e.onImageAspect})]",
      "value:e.imageAspect,onChange:e.onImageAspect,ratios:model?.ratios}),fields]",
    ],
    [
      "value:e.videoAspect,onChange:e.onVideoAspect}),",
      "value:e.videoAspect,onChange:e.onVideoAspect,ratios:model?.ratios}),fields,",
    ],
    ["children:mO.VIDEO_LENGTHS_SEC.map(e=>", "children:(times??mO.VIDEO_LENGTHS_SEC).map(e=>"],
    [
      'function O5({label:e,value:t,onChange:a}){let n={"1:1":"Square","16:9":"Landscape","9:16":"Portrait","4:3":"Wide","3:4":"Tall"};',
      "function O5({label:e,value:t,onChange:a,ratios=mO.MEDIA_ASPECTS}){const {select,titles:n}=pacAspectOptions(S,(0,M.useT)(),e,t,a,ratios);if(select)return select;",
    ],
    ["children:mO.MEDIA_ASPECTS.map(e=>{let i=t===e;", "children:ratios.map(e=>{let i=t===e;"],
  ];
  for (const [marker, patch] of changes) {
    if (!source.includes(marker)) throw Error("Unsupported Open Design project form " + marker);
    source = source.replace(marker, () => patch);
  }
  return source;
}

const picker = "09vm1gzf50fwx.js";
export function patchClient(chunk, source, catalog) {
  const list = (models, fallback) =>
    (models?.length ? models : [fallback]).map((model) => JSON.stringify(model)).join(",");
  const replacements =
    chunk === picker
      ? [
          ['["amr","claude","codex","devin",', '["amr","pacli","claude","codex","devin",'],
          ['image:new Set(["vela",', 'image:new Set(["pac-router","vela",'],
          ['video:new Set(["volcengine",', 'video:new Set(["pac-router","volcengine",'],
        ]
      : [
          [
            'provider:"volcengine",caps:["t2v","i2v","audio"],default:!0',
            'provider:"volcengine",caps:["t2v","i2v","audio"]',
          ],
          [
            'provider:"openrouter",caps:["t2v","i2v"],default:!0',
            'provider:"openrouter",caps:["t2v","i2v"]',
          ],
          [
            '{id:"vela/doubao-seedance-2-0-260128"',
            list(catalog?.video, videoModel) + ',{id:"vela/doubao-seedance-2-0-260128"',
          ],
          ['provider:"vela",caps:["t2i","i2i"],default:!0', 'provider:"vela",caps:["t2i","i2i"]'],
          ['{id:"vela/gpt-image-2"', list(catalog?.image, imageModel) + ',{id:"vela/gpt-image-2"'],
          [
            '{id:"openai",label:"OpenAI"',
            JSON.stringify(imageProvider) + ',{id:"openai",label:"OpenAI"',
          ],
        ];
  for (const [marker, replacement] of replacements) {
    if (!source.includes(marker)) throw Error("Unsupported Open Design client " + chunk);
    source = source.replace(marker, () => replacement);
  }
  return chunk === picker && catalog ? patchPicker(patchOptions(source)) : source;
}

export function installAssets(app, dir, refresh) {
  app.use(
    ["/api/media/models", "/api/tools/media/generate", "/api/runs"],
    async (_req, _res, next) => {
      await refresh();
      next();
    },
  );
  const servePreview = async (req, res) => {
    try {
      const url = previewUrl(req.query.url);
      if (!url) return res.sendStatus(400);
      const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(20000) });
      const type = response.headers.get("content-type")?.split(";")[0];
      if (!response.ok || !/^image\/(png|webp|avif|gif|jpeg)$/.test(type)) {
        await response.body?.cancel();
        return res.sendStatus(502);
      }
      res.set({
        "Content-Type": type,
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Cache-Control": "private, max-age=86400",
      });
      await NodeStreamPromises.pipeline(NodeStream.Readable.fromWeb(response.body), res);
    } catch {
      if (!res.headersSent) res.sendStatus(502);
    }
  };
  app.get("/api/pac-preview", (req, res) => {
    void servePreview(req, res);
  });
  const localePath = "/_next/static/chunks/" + localeChunk;
  const translated = patchLocales(NodeFS.readFileSync(NodePath.join(dir, localePath), "utf8"));
  app.get(localePath, (_req, res) =>
    res.type("js").set("Cache-Control", "private, no-cache").send(translated),
  );
  // The project picker has a separate allowlist from both compiled model lists.
  for (const chunk of ["11bd053hv4lcr.js", "15m7~7x54hftu.js", picker]) {
    const path = "/_next/static/chunks/" + chunk;
    const original = NodeFS.readFileSync(NodePath.join(dir, path), "utf8");
    const source = chunk === picker ? patchViews(original) : original;
    let current;
    let patched = patchClient(chunk, source, {});
    const retry =
      "(" + retryPreview.toString() + ")(" + JSON.stringify([...sources.keys()]) + ");\n";
    app.get(path, async (_req, res) => {
      const catalog = await refresh();
      if (current !== catalog) {
        patched = patchClient(chunk, source, catalog);
        current = catalog;
      }
      res
        .type("js")
        .set("Cache-Control", "private, no-cache")
        .send(retry + patched);
    });
  }
}
