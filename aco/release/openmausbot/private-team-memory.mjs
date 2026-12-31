function replace(source, hook, value, count = 1) {
  let found = 0;
  const patched = source.replaceAll(hook, () => {
    found++;
    return value;
  });
  if (found !== count) throw new Error("Review OpenMausBot team memory hook: " + hook);
  return patched;
}

// Old approvals, imports and session_search also reach the section-wide store. Never open
// that store, even on startup. In particular, "memory" searches still return the Bot's own hits.
const disabledStore = `teamMemory=Object.freeze({
  list:()=>[], promptSelection:()=>({loadedIds:[]}), adopt:()=>0,
  resolveProposal:()=>({claimed:false}), remove:()=>false, undoAccept:()=>false, undoRemove:()=>false,
  search:()=>[], scopedRecall:(scope,enabled,memoryHits)=>({
    hits:[],memoryHits:scope==="memory"&&enabled?memoryHits:[],teamHits:[],teamMemoryDisabled:scope==="team"
  })
})`;

function privateRoomMemory(source) {
  // A room's turn journal is independent of the optional background capture feature.
  let text = replace(
    source,
    "if(room&&!roomFeedsBot(room,bot)||outsideLineage.confinedWork(event.threadId)",
    "if(room||!directChatOf(bot.id,event.threadId)||outsideLineage.confinedWork(event.threadId)",
  );
  // Check the server-issued turn identity before dispatching, including older tool clients
  // and pending approvals. A missing thread is not a private chat.
  const memory = "let memoryThread=internalCapability.threadId,";
  text = replace(
    text,
    memory,
    `if(["/api/internal/memory","/api/internal/memory/log","/api/internal/session-search","/api/internal/session-read"].includes(path4)
      && !directChatOf(internalSender.id,internalCapability.threadId))
      return json(res,403,{error:"Private memory is unavailable in a room."});` + memory,
  );
  const pending = "writeMemory:(botId3,threadId,change)=>{";
  text = replace(
    text,
    pending,
    pending +
      'if(!directChatOf(botId3,threadId))return "Private memory is unavailable in a room.";',
  );

  // A room with no pinned project otherwise starts inside the member's MEMORY.md folder.
  const task =
    "ensureTaskWorkspaceWithSkills(bot.id,threadId,skillsHost.turnImports(bot,threadId,instance))";
  text = replace(
    text,
    "workspace=worksInWorkspace?ensureWorkspace(bot.id,appLanguage()):void 0,cwd=workspace&&(cloudGuestOpened(threadId)||roomLinkLimited)?" +
      task +
      ":groupTurnCwd(workspace,",
    "workspace=worksInWorkspace?" +
      task +
      ":void 0,cwd=workspace&&(cloudGuestOpened(threadId)||roomLinkLimited)?workspace:groupTurnCwd(workspace,",
  );
  text = replace(
    text,
    "assertRoomFolder(cwd),workspace&&bot.memoryEnabled!==!1&&beginMemoryTurn(teamHost.layer(bot.id,threadId),threadId),workspace&&(botBox.lend(bot.id,threadId,teamHost.layerDirs(bot.id,threadId)),teamFilesHost.beginTurn(bot.id,threadId))",
    "assertRoomFolder(cwd),workspace&&teamFilesHost.beginTurn(bot.id,threadId)",
  );
  text = replace(
    text,
    /workspaceLocationsPrompt\(bot.id,cwd,readyBot.cwd,\{\s*attachFile:!!integrations.agents&&!CLOUD_HOME&&!HOSTED_WORKSPACE\}\)/g,
    '"Current room working folder: "+JSON.stringify(cwd)',
  );
  text = replace(
    text,
    /let roomMemoryOpts=.{1,450}?(?=;recordTurnPlace\(bot.id,threadId)/gs,
    'let roomMemoryOpts={enabled:false},roomMemory="",recentLines=[]',
  );
  text = replace(
    text,
    '{id:"recall",label:"Recall",text:integrations.agents&&bot.memoryEnabled!==!1?SESSION_SEARCH_SYSTEM_PROMPT:""},',
    "",
  );
  return replace(
    text,
    'let roomRecalled=cardContinuation?"":autoRecallPrompt(bot,threadId,resolvedLatestImages.text,{conversations:!1,userName}),',
    'let roomRecalled="",',
  );
}

export function privateTeamMemory(source) {
  let text = replace(
    privateRoomMemory(source),
    'teamMemory=new TeamMemory(join260(DATA_DIR,"team-memory.json"))',
    disabledStore,
  );
  text = replace(
    text,
    /\{id:"team-memory",label:"Team memory",text:[^{}]*TEAM_MEMORY_PROMPT:[^{}]*\},/g,
    "",
    3,
  );
  text = replace(
    text,
    /if\(method==="POST"&&path4==="\/api\/internal\/team-memory"\)\{.{1,3000}?\}(?=if\(await dispatchRoutes\(\[createCheckBackToolRoutes)/gs,
    'if(method==="POST"&&path4==="/api/internal/team-memory")return json(res,403,{error:"Team memory is disabled."});',
  );
  const admin = 'if(path4==="/api/team-memory"&&(method==="GET"||method==="POST"))';
  return replace(
    text,
    admin,
    'if(method!=="GET"&&(path4==="/api/team-memory"||path4.startsWith("/api/team-memory/")))return json4(res,403,{error:"Team memory is disabled."});' +
      admin,
  );
}

export function privateTeamMemoryTools(source) {
  const room = "ROOM_REFUSED_TOOL_NAMES=new Set([";
  let text = replace(source, room, room + '"memory_update","memory_log","session_search",');
  text = replace(text, /\{name:"propose_team_memory",.{1,1200}?\},(?=\{name:"skills_list")/gs, "");
  text = replace(text, ", plus accepted team notes (including notes omitted from your prompt)", "");
  text = replace(text, " scope=team searches only shared accepted notes.", "");
  text = replace(text, '"team" for accepted shared notes; ', "");
  text = replace(text, '"memory","team","threads"', '"memory","threads"');
  return replace(
    text,
    "Memory is off for this bot, so team memory cannot be read or searched.",
    "Team memory is disabled.",
  );
}
