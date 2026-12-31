// OpenMausBot 0.1.213 has one profile per person. A PAC Bot can learn the same facts
// in its own notes, but can never publish them to, or consume them from, that profile.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { privateForgotten } from "./private-forgotten.mjs";
import { privateTeamMemory, privateTeamMemoryTools } from "./private-team-memory.mjs";

const file = process.argv[2];
const entry = NodeFS.readFileSync(file, "utf8");
const manifest = NodePath.resolve(NodePath.dirname(file), "../package.json");
const pkg = JSON.parse(NodeFS.readFileSync(manifest, "utf8"));
if (pkg.version !== "0.1.213") throw new Error("Review OpenMausBot memory isolation");

function replace(source, hook, value) {
  if (source.split(hook).length !== 2) throw new Error("Review OpenMausBot memory hook: " + hook);
  return source.replace(hook, () => value);
}

function patchChunk(symbol, transform) {
  const chunk = entry.match(
    new RegExp("import\\{[^}]*\\b" + symbol + '\\b[^}]*\\}from"(\\./chunk-[A-Z0-9]+\\.js)"'),
  )?.[1];
  if (!chunk) throw new Error("Review OpenMausBot import: " + symbol);
  const target = NodePath.join(NodePath.dirname(file), chunk);
  NodeFS.writeFileSync(target, transform(NodeFS.readFileSync(target, "utf8")));
}

function privateProfile(source) {
  // Keep the upstream authorization and length checks for "prefer". Its normal append
  // path handles journaling, overflow, and re-learning something explicitly requested.
  let text = replace(
    source,
    /opts\.prefer\.scoped\|\|clearForgotten\(text23\);let saved=opts\.prefer\.save\(text23\);.{1,220}?(?=\}if\(body6\.action==="forget"\))/s,
    'body6={action:"append",text:text23};',
  );
  // Disconnect both automatic learning and explicit forget, including already queued work.
  text = replace(
    text,
    /aboutMeFacts=createAboutMe\(.{1,500}?\)(?=,personPreference=createPersonPreference\()/s,
    "aboutMeFacts={learn:()=>0,forget:()=>[]}",
  );
  text = replace(
    text,
    "patch.memoryLearnAboutMe=body6.memoryLearnAboutMe",
    "patch.memoryLearnAboutMe=false",
  );
  text = replace(text, "aboutMe:host2.config().profile?.aboutMe", "aboutMe:void 0");
  text = replace(
    text,
    "if(patch.newBotDefaults){",
    'if(patch.newBotDefaults){if(Object.keys(patch.newBotDefaults.memory).length)return json4(res,400,{error:"Save notes on an individual bot."});',
  );
  text = replace(
    text,
    /section5\(\{id:"profile\.aboutMe".{1,700}?\}\),(?=section5\(\{id:"bots\.everyBotRules")/s,
    "",
  );
  text = replace(text, /memoryLearnAboutMe:\{label:"learning facts into About me"[^}]+\},/, "");
  return replace(
    text,
    /canDelegate&&"A standing preference the person states for all their bots[^"]+",/,
    "",
  );
}

function privateTools(source) {
  let text = replace(
    source,
    /from your notes, topic notes and About me, for good; prefer saves[^"]*?never tell each bot\./,
    "from your own notes and topic files. prefer saves a standing preference only in your own MEMORY.md.",
  );
  text = replace(text, /function preferText\(r\)\{.{1,650}?(?=function forgetText\()/s, "");
  text = replace(text, 'args.action==="prefer"?{text:preferText(r)}:', "");
  text = replace(
    text,
    ",aboutMe=list(r.aboutMe);if(!notes.length&&!aboutMe.length)",
    ";if(!notes.length)",
  );
  text = replace(
    text,
    /: not in your notes, not in About me\..{1,300}?propose_team_memory action=forget\./s,
    " in your own notes.",
  );
  text = replace(text, "new Set([...notes,...aboutMe])", "new Set(notes)");
  return replace(
    text,
    /Forgotten everywhere it was saved\$\{aboutMe\.length\?[^}]+\}/,
    "Forgotten from your own notes",
  );
}

// The provider launch, including prestart, has the server's trusted turn identity.
// A room can use its own task folder but never the Bot's private notebook.
const boot = "await startBotBoxAtBoot({dataDir:DATA_DIR,port:PORT2});";
const server =
  replace(
    privateTeamMemory(privateForgotten(privateProfile(entry))),
    boot,
    "configureMemoryFiles(DATA_DIR,directChatOf);" + boot,
  ) + '\nimport { configureMemoryFiles } from "./pac-memory-files.mjs";\n';
NodeFS.copyFileSync(
  new URL("./memory-files.mjs", import.meta.url),
  NodePath.join(NodePath.dirname(file), "pac-memory-files.mjs"),
);
patchChunk(
  "spawnCli",
  (source) =>
    replace(
      source,
      "start=()=>spawn2(boxed?.command??resolved.command,boxed?.args??resolved.args,{...spawnOpts,",
      "start=()=>spawn2(...memoryLaunch(boxed?.command??resolved.command,boxed?.args??resolved.args,options,owner,currentTurn()),{...spawnOpts,",
    ) + '\nimport { memoryLaunch } from "./pac-memory-files.mjs";\n',
);
patchChunk("userProfileSystemPrompt", (source) =>
  replace(
    source,
    /,text=profile\?\.aboutMe\?\.trim\(\);.{1,400}?:named(?=\}function everyBotRulesPrompt)/s,
    ";return named",
  ),
);
// The dialog copies defaults into individual files, while direct creation uses the
// server's defaults. Hide old notes from both and keep them intact on unrelated edits.
patchChunk("loadConfig", (source) => {
  const text = replace(
    source,
    "cfg=structuredClone(storedConfig.read())",
    "cfg=structuredClone(storedConfig.read()),cfg.newBotDefaults&&(cfg.newBotDefaults.memory={})",
  );
  return replace(
    text,
    "disk.newBotDefaults=checkedPatch.newBotDefaults",
    "disk.newBotDefaults={...checkedPatch.newBotDefaults,memory:disk.newBotDefaults?.memory??{}}",
  );
});
patchChunk("roomMemoryCaptureEnabled", (source) =>
  replace(
    source,
    /function roomMemoryCaptureEnabled\(cfg\)\{\s*return cfg\.features\?\.roomMemoryCapture===!0\}/,
    "function roomMemoryCaptureEnabled(){return false}",
  ),
);
patchChunk("writeMemoryFile", (source) =>
  replace(
    source,
    /your notes, topic notes and About me.{1,450}?Never pass it on to each bot\./s,
    "your own notes and topic files. Save standing preferences with memory_update action prefer in your own notes only.",
  ),
);
patchChunk("CREDENTIAL_TARGETS", (source) => privateTeamMemoryTools(privateTools(source)));
// The CLI sign-in is shared. Its automatic memory must stay off even for Bots using
// the machine's provider settings or working in the same project.
patchChunk("CodexConnection", (source) => {
  const text = replace(
    source,
    "function codexToolSurfaceArgs(){return[",
    'function codexToolSurfaceArgs(){return["-c","features.memories=false","-c","features.external_agent_memory_import=false",',
  );
  return replace(text, /isolated\?CLAUDE_OWN_MEMORY_OFF:\s*\{\}/, "CLAUDE_OWN_MEMORY_OFF");
});
NodeFS.writeFileSync(file, server);
NodeFS.writeFileSync(manifest, JSON.stringify({ ...pkg, pacPrivateMemory: 2 }, null, 2) + "\n");
