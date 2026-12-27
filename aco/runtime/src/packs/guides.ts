/**
 * 能力包 · 说明: the guide each pack installs as a shared skill. A guide names no upstream tool,
 * since a connector's tools are only known once it is connected; it tells the Agent how to find
 * them and how to work with the service without surprising the person it works for.
 */

const guide = (name: string, description: string, body: string) =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\n${body.trim()}\n`;

const FINDING = (server: string) =>
  `This computer's connector for it is \`${server}\`. Its tools are named \`pac_mcp_${server.replaceAll("-", "_")}_*\`: find the one you need with \`pac_tools_search\`, read its arguments with \`pac_tools_describe\`, and call it with \`pac_call\`. If none is found, the connector is off or signed out: say so and ask the user to check it in the App Center.`;

export const PACK_GUIDES: Readonly<Record<string, string>> = {
  notion: guide(
    "pack-notion",
    "Work in the user's Notion: find, read, write and organise pages and databases. Use when a task mentions Notion, a page, a wiki, meeting notes or a database kept there.",
    `
# Notion

${FINDING("notion")}

## Before you write

- Search first. Titles repeat in a workspace; confirm the page by its location or last edit before changing it.
- Read a page before editing it, and change only the part the task is about. Do not rewrite a whole page to change one section.
- A database row is a page with properties. Read the database's properties before adding or updating rows, and use the property names and option values that exist.

## Writing

- New notes go where the user says. If they did not say, ask rather than creating a page at the top of the workspace.
- Keep the page's own structure and tone: headings, to-do lists and callouts stay what they were.
- Never delete or archive a page unless the user asked for exactly that page to go.

## Telling the user

Say which page you changed and give its link, so they can open it and check.
`,
  ),
  "brave-search": guide(
    "pack-brave-search",
    "Search the web, news, images and videos with Brave Search. Use when a task needs current information, a source to cite, or something this computer does not hold.",
    `
# Brave Search

${FINDING("brave-search")}

## Searching well

- Search with the words a page would contain, not the question as asked. Add a year or a site name when it narrows the answer.
- Use news search for something that happened recently, and web search for everything else.
- One query rarely settles a question. Run a second with different words before concluding nothing exists.

## Using what you find

- A result's snippet is a lead, not a fact: open the page when the answer matters.
- Prefer the original source over a page that repeats it, and say when sources disagree.
- Give the link for each claim you take from the web, and say when it was published if that changes its weight.

## Cost

Each search uses the user's Brave quota. Do not repeat a query you already ran in this task.
`,
  ),
  deepwiki: guide(
    "pack-deepwiki",
    "Ask questions about a public GitHub repository through DeepWiki: its structure, how a feature works, where something is implemented. Use before reading an unfamiliar open-source codebase by hand.",
    `
# DeepWiki

${FINDING("deepwiki")}

## When it helps

- Getting the shape of a public repository you have not seen: what its parts are and how they fit.
- Finding where a behaviour is implemented, so you read two files and not two hundred.
- It only knows public repositories. For the user's private code, read the files on this computer.

## Asking

- Name the repository as \`owner/name\`.
- Ask one concrete question at a time ("how does X retry failed uploads?"), not "explain this project".

## Trusting the answer

Its answers are generated from an index that can lag the repository. Before acting on a detail (a function name, a default value, a file path), check it in the repository itself.
`,
  ),
};
