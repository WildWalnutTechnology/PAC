// Only patch the pinned server's own text. User instructions, chat history and paths stay verbatim.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const file = process.argv[2];
const entry = NodeFS.readFileSync(file, "utf8");
const identity =
  'You are PAC Bot. Use the exact name "PAC Bot" for yourself and your features, including the vault, even if older messages or tools use another name.';

function replace(source, hook, value, count = 1) {
  if (source.split(hook).length !== count + 1)
    throw new Error("Review OpenMausBot identity hook: " + hook);
  return source.replaceAll(hook, () => value);
}

function patchChunk(symbol, transform) {
  const chunk = entry.match(
    new RegExp("import\\{[^}]*\\b" + symbol + '\\b[^}]*\\}from"(\\./chunk-[A-Z0-9]+\\.js)"'),
  )?.[1];
  if (!chunk) throw new Error("Review OpenMausBot import: " + symbol);
  const target = NodePath.join(NodePath.dirname(file), chunk);
  NodeFS.writeFileSync(target, transform(NodeFS.readFileSync(target, "utf8")));
}

patchChunk("botPersona", (source) => {
  let text = replace(
    source,
    "You are ${bot.name}, a personal bot in OpenMausBot.",
    identity + " Your chat nickname is ${bot.name}.",
  );
  text = replace(
    text,
    "You are also this person's MausBot, their helper for everything in OpenMausBot.",
    "You are also this person's helper for using the app.",
  );
  return replace(
    text,
    /OpenMausBot(?= hands it over| sign-in update:| tools are reached| types the password)/g,
    "PAC Bot",
    4,
  );
});

patchChunk("peerRosterPrompt", (source) =>
  replace(source, "click through OpenMausBot yourself", "click through the app yourself"),
);

// Migrate only the marked default under its original or previous PAC name. Keep custom nicknames.
patchChunk("ensureDefaultBot", (source) => {
  const text = replace(
    source,
    "name:takeImportName(DEFAULT_BOT_NAME,taken)",
    'name:takeImportName("PAC Bot",taken)',
  );
  return replace(
    text,
    "if(marked[0])return remember(",
    `
    if (marked[0] && (marked[0].name === DEFAULT_BOT_NAME || marked[0].name === "Pac Bot") &&
        !store.bots.some(b => b.id !== marked[0].id && b.name.trim().toLowerCase() === "pac bot")) {
      marked[0] = store.patchBot(marked[0].id, { name: "PAC Bot", sidebarHidden: marked[0].sidebarHidden }) ?? marked[0];
    }
    if(marked[0])return remember(`,
  );
});

// Codex sends this notice ahead of updated instructions on resume.
patchChunk("CodexConnection", (source) =>
  replace(source, "block supplied by OpenMausBot", "block supplied by PAC Bot", 2).replaceAll(
    "No OpenMausBot bot-specific instructions",
    "No PAC Bot instructions",
  ),
);

// This chunk contains tool descriptions and results. Keep the upstream bug-report recipient.
patchChunk("CREDENTIAL_TARGETS", (source) => {
  const text = replace(source, "Find an OpenMausBot tool", "Find a PAC Bot tool");
  return replace(text, /OpenMausBot(?!'s developers)/g, "PAC Bot", 25);
});

let server = replace(
  entry,
  /You are \$\{bot\.name\}, a bot in the room (?:\\\n)?"\$\{readyGroup\.name\}" in OpenMausBot\./g,
  identity + ' Your nickname in the room "${readyGroup.name}" is ${bot.name}.',
);
server = replace(
  server,
  "Reply to the conversation above as ${bot.name}.",
  "Reply to the conversation above as PAC Bot.",
);
server = replace(
  server,
  "You are ${botName}, an AI assistant.",
  identity + " Your chat nickname is ${botName}.",
);
server = replace(server, "OpenMausBot reports it to you", "PAC Bot reports it to you");
server = replace(server, "OpenMausBot teamwork", "PAC Bot teamwork");
server = replace(server, "an OpenMausBot teammate", "a PAC Bot teammate");

// Sign-in and credential cards resume paused turns with a new message. Some literals span lines.
server = replace(
  server,
  /OpenMausBo(?:\\\n)?t(?= (?:sign-in update:|handoff update:|connection update:|MCP sign-in))/g,
  "PAC Bot",
  13,
);
const cards = server.match(/function refText\([\s\S]*?function sweepBases\(/)?.[0];
if (!cards) throw new Error("Review OpenMausBot credential messages");
server = replace(server, cards, replace(cards, /OpenM(?:\\\n)?ausBot/g, "PAC Bot", 17));
NodeFS.writeFileSync(file, server);
