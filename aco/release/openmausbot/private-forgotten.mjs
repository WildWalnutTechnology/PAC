// Legacy forget requests have no owner. Keep them as a read-only veto. An explicit save
// releases a veto for just this Bot, without copying the old profile into its storage.
const ledger = `
function pacForgottenKey(value) {
  return createHash("sha256").update(value).digest("hex");
}
function pacForgottenPath(layer) {
  return join48(DATA_DIR, "pac-forgotten-" + pacForgottenKey(layer) + ".json");
}
function pacForgotten(layer) {
  const path = pacForgottenPath(layer);
  let state = { forgotten: [], released: [] };
  try {
    state = JSON.parse(readFileSync43(path, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return {
    state,
    save: () => writeFileAtomic(path, JSON.stringify(state), { mode: 0o600 }),
  };
}
function isForgotten(layer, text) {
  const { state } = pacForgotten(layer);
  return forgottenIn(state)(text) || load2().forgotten.some(passage =>
    passageMatcher(passage)?.(text) && !state.released.includes(pacForgottenKey(passage)));
}
function rememberForgotten(layer, passage) {
  const { state, save } = pacForgotten(layer);
  const folded = foldForMatch(passage);
  state.forgotten = [...state.forgotten.filter(p => p !== folded), folded].slice(-MAX_FORGOTTEN);
  save();
}
function clearForgotten(layer, text) {
  const { state, save } = pacForgotten(layer);
  const matches = passage => passageMatcher(passage)?.(text);
  const kept = state.forgotten.filter(p => !matches(p));
  const released = load2().forgotten.filter(matches).map(pacForgottenKey);
  if (kept.length === state.forgotten.length && !released.length) return;
  state.forgotten = kept;
  state.released = [...new Set([...state.released, ...released])].slice(-MAX_FORGOTTEN);
  save();
}
function pacKnowsPreference(layer, text) {
  const active = withoutSuperseded(withoutExpired(readMemoryFile(layer).text, memoryDate()).text);
  return notebookIdentities(active).has(factIdentity(text));
}
`;

export function privateForgotten(source) {
  const calls = source.match(/\b(?:isForgotten|rememberForgotten|clearForgotten)\(/g);
  if (calls?.length !== 10) throw new Error("Review OpenMausBot forget call sites");
  for (const [pattern, replacement, count = 1] of [
    [/function isForgotten\(text23\)\{[\s\S]*?(?=function removeLearned\()/g, ledger],
    [/rememberForgotten\(\s*passage,mentions\)/g, "rememberForgotten(layer,passage)"],
    [/clearForgotten\(body6\.text\)/g, "clearForgotten(layer,body6.text)", 2],
    [
      /body6=\{action:"append",text:text23\};/g,
      'if(pacKnowsPreference(layer,text23)){clearForgotten(layer,text23);return{ok:true,preference:"known"}}$&',
    ],
    [
      /case"bot\.deleted":sentThreads\.delete\(change\.botId\);/g,
      '$&try{rmSync(pacForgottenPath(change.botId),{force:true})}catch{console.error("Could not remove forget records for deleted bot.")}',
    ],
    [/isForgotten\(item\.candidate\.text\)/g, "isForgotten(id14,item.candidate.text)"],
    [/isForgotten\((candidate\.text|item\.text|item\.now)\)/g, "isForgotten(botId3,$1)", 3],
  ]) {
    if (source.match(pattern)?.length !== count)
      throw new Error("Review OpenMausBot forget hook " + pattern);
    source = source.replace(pattern, replacement);
  }
  return source;
}
