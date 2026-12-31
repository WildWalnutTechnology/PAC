import * as NodeFS from "node:fs";

// The release and the isolated daemon carry their own copy of this shared artwork.
const staged = new URL("./pac-logo.json", import.meta.url);
export const pacLogo = JSON.parse(
  NodeFS.readFileSync(
    NodeFS.existsSync(staged)
      ? staged
      : new URL("../../../shared/pac-artwork/pac-logo.json", import.meta.url),
    "utf8",
  ),
);

function pacliIcon(jsx, logo, size, className) {
  return jsx.jsx("svg", {
    className: "agent-icon pacli-icon" + (className ? " " + className : ""),
    "aria-hidden": true,
    width: size,
    height: size,
    viewBox: logo.icon.viewBox,
    // The project composer normally hides the agent mark when it shows the model.
    style: { display: "block" },
    fill: "none",
    stroke: "currentColor",
    strokeWidth: logo.icon.strokeWidth,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    children: logo.paths.map((d) => jsx.jsx("path", { d }, d)),
  });
}

// The pinned client's compact home switcher and project avatar omit the
// agent control. Both already receive the app's live agents and config
// callbacks. Mount one shared picker there, keeping the outer popovers,
// settings, API providers, and project retry handling owned by Open Design.
export function pacCliPicker({
  react,
  jsx,
  Icon,
  config,
  agents,
  changeAgent,
  changeModel,
  close,
  useI18n,
  height,
  project,
}) {
  const [cliQuery, setCliQuery] = react.useState("");
  const [query, setQuery] = react.useState("");
  const root = react.useRef(null);
  const list = agents.filter((agent) => agent.available && agent.pacCli);
  const current = config.mode === "daemon" && list.find((agent) => agent.id === config.agentId);
  const models = current?.models ?? [];
  const saved = config.agentModels?.[current?.id]?.model;
  const selected = models.some((m) => m.id === saved)
    ? saved
    : !saved || saved === "default"
      ? (models.find((m) => m.default)?.id ?? models[0]?.id)
      : null;
  const cliFilter = cliQuery.toLowerCase().trim();
  const choices = list.filter((agent) =>
    (agent.name + " " + agent.id).toLowerCase().includes(cliFilter),
  );
  const filter = query.toLowerCase().trim();
  const matches = models.filter((model) =>
    (model.label + " " + model.id).toLowerCase().includes(filter),
  );
  const { t } = useI18n();
  const label = t("inlineSwitcher.modelLabel");
  const choose = (id) => {
    setCliQuery("");
    setQuery("");
    changeAgent(id);
  };
  react.useLayoutEffect(() => {
    const group = root.current?.querySelector("[data-pac-models]");
    if (group) group.scrollTop = 0;
    for (const el of root.current?.querySelectorAll('[aria-checked="true"]') ?? [])
      el.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [current?.id, selected, filter, cliFilter]);

  if (!list.length) return null;
  // External API/cloud users can explicitly switch to a local CLI here
  // without losing the current API config or replacing its model list.
  if (
    config.mode !== "daemon" ||
    (config.agentId && !current && agents.some((a) => a.id === config.agentId && a.available))
  )
    return jsx.jsxs("select", {
      "aria-label": "CLI",
      className: "avatar-select",
      value: "",
      onChange: (event) => choose(event.target.value),
      children: [
        jsx.jsx("option", { value: "", disabled: true, children: t("inlineSwitcher.useCli") }),
        ...list.map((agent) =>
          jsx.jsx("option", { value: agent.id, children: agent.name }, agent.id),
        ),
      ],
    });

  const search = (name, placeholder, value, setter, matchCount, selector) =>
    jsx.jsx("input", {
      type: "search",
      value,
      "aria-label": name,
      placeholder,
      onChange: (event) => setter(event.target.value),
      onKeyDown: (event) => {
        if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        if (matchCount === 1) root.current.querySelector(selector)?.click();
      },
    });
  const row = (id, name, active, action, agent) =>
    jsx.jsxs(
      "button",
      {
        type: "button",
        role: "radio",
        "aria-checked": active,
        "aria-label": name,
        "data-testid": agent
          ? "inline-model-switcher-agent-" + id
          : (project ? "avatar-model-option-" : "inline-model-switcher-compact-model-") + id,
        title: agent || id === name ? name : name + " · " + id,
        className: "avatar-model-option" + (active ? " is-active" : ""),
        onClick: action,
        children: [
          agent && jsx.jsx(Icon, { id, size: 16 }),
          jsx.jsx("span", { className: "pac-choice-label", children: name }),
          active && jsx.jsx("span", { "aria-hidden": true, children: "✓" }),
        ],
      },
      id,
    );

  return jsx.jsxs("div", {
    ref: root,
    className: "pac-cli-picker",
    "data-testid": "pac-cli-picker",
    style: { height: Math.max(148, Math.min(388, (height ?? 440) - 76)) },
    children: [
      jsx.jsx("style", { children: pacPickerStyles }),
      search(
        "CLI",
        t("pac.searchCli") + " · " + list.length,
        cliQuery,
        setCliQuery,
        choices.length,
        "[data-pac-agents] button",
      ),
      search(
        label,
        t("pac.searchModel") + (models.length ? " · " + models.length : ""),
        query,
        setQuery,
        matches.length,
        "[data-pac-models] button",
      ),
      jsx.jsx("div", {
        className: "avatar-model-list",
        role: "radiogroup",
        "aria-label": "CLI",
        "data-pac-agents": true,
        children: !choices.length
          ? jsx.jsx("small", { children: t("pac.noCli") })
          : choices.map((agent) =>
              row(agent.id, agent.name, current?.id === agent.id, () => choose(agent.id), true),
            ),
      }),
      jsx.jsxs("div", {
        className: "avatar-model-list",
        role: "radiogroup",
        "aria-label": label,
        "data-pac-models": true,
        "data-testid": project ? "avatar-model-list" : "inline-model-switcher-agent-model",
        children: [
          current &&
            (current.authStatus === "missing"
              ? jsx.jsx("small", {
                  children: t("pac.signIn", { name: current.name }),
                })
              : current.modelsSource === "fallback"
                ? jsx.jsx("small", {
                    children: t("pac.noList"),
                  })
                : selected === null &&
                  jsx.jsx("small", {
                    children: t("pac.lastMissing"),
                  })),
          !current && jsx.jsx("small", { children: t("pac.selectCli") }),
          current && matches.length === 0 && jsx.jsx("small", { children: t("pac.noModel") }),
          ...matches.map((model) =>
            row(
              model.id,
              model.label,
              model.id === selected,
              () => {
                changeModel(current.id, { model: model.id, serviceTier: undefined });
                close(false);
              },
              false,
            ),
          ),
        ],
      }),
    ],
  });
}

const pacPickerStyles = [
  ".pac-cli-picker{display:grid;grid-template-columns:38% minmax(0,1fr);grid-template-rows:32px minmax(0,1fr);gap:5px 6px;flex:none;color:var(--text);font-size:13px}",
  ".pac-cli-picker input::placeholder{color:var(--text-muted);opacity:.78}",
  ".pac-cli-picker input{appearance:none;border:1px solid var(--border);background:var(--bg-panel);color:inherit;min-width:0;padding:5px 9px;border-radius:var(--radius-sm);font:inherit}",
  ".pac-cli-picker .avatar-model-list{max-height:none;scrollbar-width:thin;min-width:0;min-height:0;scroll-padding:2px;padding:2px;box-sizing:border-box}",
  ".pac-cli-picker .avatar-model-list:first-of-type{border-right:1px solid var(--material-separator);padding-right:6px}",
  ".pac-cli-picker .avatar-model-option{height:32px;flex:none;min-width:0;font-size:13px;gap:6px;padding-inline:7px}",
  ".pac-cli-picker .avatar-model-option[aria-checked=true]{background:var(--bg-fill-secondary);font-weight:600}",
  ".pac-cli-picker .pac-choice-label{min-width:0;flex:1;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}",
  ".pac-cli-picker small{padding:6px 8px;font-size:12px;line-height:1.5;color:var(--text-muted)}",
].join("");

// Keep an explicitly saved direct Router selection usable for older projects,
// but never offer it as a second PACLI in a fresh local scan.
export function pacAgentChoices(agents, active) {
  return active === "pac-router" ? agents : agents.filter((agent) => agent.id !== "pac-router");
}

export function patchPicker(source) {
  const icon = "function k8({id:e,size:t=36,className:a}){";
  const changes = [
    // The same native icon component is used in setup, settings and both composers.
    [
      icon,
      pacliIcon.toString() +
        "\n" +
        icon +
        'if(e==="pacli")return pacliIcon(S,' +
        JSON.stringify(pacLogo) +
        ",t,a);",
    ],
    [
      "function Oz({",
      "const pacPickerStyles=" +
        JSON.stringify(pacPickerStyles) +
        ";\n" +
        pacAgentChoices.toString() +
        "\n" +
        pacCliPicker.toString() +
        "\nfunction Oz({",
    ],
    // The live list and the return value of a manual scan both feed onboarding.
    [
      "()=>eh7(ey,ev.current,ez.current.scoped),[ey,eC]",
      "()=>pacAgentChoices(eh7(ey,ev.current,ez.current.scoped),E.agentId),[ey,eC,E.agentId]",
    ],
    [
      "a=efa(e);return mN(aF.track,a)",
      "a=pacAgentChoices(efa(e),R.current.agentId);return mN(aF.track,a)",
    ],
    // The initial config written by older installations has model:"" or
    // the synthetic "default". Resolve that identically in both chips and
    // the run payload. Preserve explicit ids, including custom models.
    [
      "function Te(e,t){return N7(e,t)??t}",
      'function Te(e,t){if(e?.pacCli&&(!t?.model||("default"===t.model&&!e.models?.some(m=>m.id==="default"))))return {...t,model:N9(e)};return N7(e,t)??t}',
    ],
    ["let t={...R.current,agentId:e};", 'let t={...R.current,mode:"daemon",agentId:e};'],
    // Home compact popover. Fit the two lists within its actual viewport.
    [
      "A(e=>e?.up===o&&e.maxHeight===s?e:{up:o,maxHeight:s})",
      "const width=Math.min(446,window.innerWidth-24),left=Math.max(12-e.left,Math.min(e.width-width,window.innerWidth-12-e.left-width));A(e=>e?.up===o&&e.maxHeight===s&&e.width===width&&e.left===left?e:{up:o,maxHeight:s,width,left})",
    ],
    [
      'overflowY:"auto"}:void 0,children:[n?null:(0,S.jsxs)("div",{className:"inline-switcher__row"',
      'overflowY:"auto",width:P.width,left:P.left,right:"auto"}:void 0,children:[(0,S.jsx)(pacCliPicker,{jsx:S,react:z,Icon:k8,config:e,agents:t,changeAgent:o,changeModel:s,close:v,useI18n:M.useI18n,height:P?.maxHeight}),n?null:(0,S.jsxs)("div",{className:"inline-switcher__row"',
    ],
    [
      'n?(0,S.jsx)("div",{className:"inline-switcher__row",children:ed&&eA.length',
      'n&&ed?.pacCli&&"daemon"===e.mode?null:n?(0,S.jsx)("div",{className:"inline-switcher__row",children:ed&&eA.length',
    ],
    [
      'ref:b,"data-testid":"inline-model-switcher",children:',
      'ref:b,"data-testid":"inline-model-switcher",style:n&&ed?.pacCli&&"daemon"===e.mode?{maxWidth:"min(320px,50vw)"}:void 0,children:',
    ],
    [
      'className:"inline-switcher__chip-icon","aria-hidden":"true",children:e3?',
      'className:"inline-switcher__chip-icon","aria-hidden":"true",children:e3&&!(ed?.pacCli&&"daemon"===e.mode)?',
    ],
    [
      '"data-testid":"inline-model-switcher-chip",onClick:e6,',
      '"data-testid":"inline-model-switcher-chip",onClick:e6,style:n&&ed?.pacCli&&"daemon"===e.mode?{maxWidth:"100%"}:void 0,title:n?e4+" · "+e1:void 0,',
    ],
    [
      'className:"inline-switcher__chip-model-name",children:e2',
      'className:"inline-switcher__chip-model-name",style:ed?.pacCli&&"daemon"===e.mode?{opacity:1,maxWidth:"none",marginLeft:0}:void 0,children:ed?.pacCli&&"daemon"===e.mode?e4+" · "+e1:e2',
    ],
    [
      'ez&&"default"!==e_?ez:m("inlineSwitcher.modelDefault")',
      'ed?.pacCli?(ez||e_||m("inlineSwitcher.modelDefault")):ez&&"default"!==e_?ez:m("inlineSwitcher.modelDefault")',
    ],
    // Project chat uses a body portal and a different placement algorithm.
    [
      "i=Math.min(208,Math.max(0,n-a)),r=Math.min(Math.max(t?e.right-i:e.left,a),n-i)",
      "i=Math.min(446,window.innerWidth-32),r=Math.min(Math.max(t?e.right-i:e.left,16),window.innerWidth-16-i)",
    ],
    [
      'style:P,children:["daemon"===e.mode?(0,S.jsx)(S.Fragment,{children:ep&&E?',
      'style:P,children:[(0,S.jsx)(pacCliPicker,{jsx:S,react:z,Icon:k8,config:e,agents:t,changeAgent:a,changeModel:n,close:b,useI18n:M.useI18n,height:P.maxHeight,project:true}),"daemon"===e.mode&&!E?.pacCli?(0,S.jsx)(S.Fragment,{children:ep&&E?',
    ],
    [
      '"data-tooltip":m("avatar.title"),title:m("avatar.title"),"aria-label":m("avatar.title")',
      'title:E?.pacCli&&"daemon"===e.mode?E.name+" · "+(ee||J||""):m("avatar.title"),"aria-label":E?.pacCli&&"daemon"===e.mode?E.name+" · "+(ee||J||""):m("avatar.title")',
    ],
    [
      'className:"avatar-agent-trigger__model",children:em?',
      'className:"avatar-agent-trigger__model",style:{maxWidth:"min(230px,36vw)",whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis",display:"block"},children:E?.pacCli&&"daemon"===e.mode?E.name+" · "+(ee||J||""):em?',
    ],
  ];
  for (const [marker, patch] of changes) {
    if (!source.includes(marker)) throw Error("Unsupported Open Design CLI picker " + marker);
    source = source.replace(marker, () => patch);
  }
  return source;
}
