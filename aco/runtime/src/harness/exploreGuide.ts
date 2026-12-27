/** The turn context entry that carries the guide. Codex takes this one as instructions. */
export const EXPLORE_CONTEXT_KEY = "pac_explore";

/** How far an Explore conversation goes, set by the reasoning effort the user picked. */
export type ExploreDepth = "quick" | "standard" | "deep" | "exhaustive";

const DEPTH_BY_EFFORT: Readonly<Record<string, ExploreDepth>> = {
  none: "quick",
  off: "quick",
  minimal: "quick",
  low: "quick",
  medium: "standard",
  high: "deep",
  persistent: "deep",
  xhigh: "exhaustive",
  max: "exhaustive",
  ultra: "exhaustive",
  ultrathink: "exhaustive",
};

/** An effort no Harness has named yet gets the middle setting. */
export const exploreDepth = (effort: string | undefined): ExploreDepth =>
  DEPTH_BY_EFFORT[effort?.trim().toLowerCase() ?? ""] ?? "standard";

const SETTINGS: Readonly<Record<ExploreDepth, string>> = {
  quick:
    "Quick. Answer directly from what you know and look up only what may have changed. A few focused paragraphs are enough. Do not start subagents.",
  standard:
    "Standard. Check several independent sources before you answer. Cover the background, the main points with their evidence, the caveats and what follows in practice. Aim for about 800 to 1,500 words (1,500 to 2,500 characters in Chinese). Do not start subagents.",
  deep: "Deep. Split the question into sub-questions and research each one, usually across 8 or more sources, including ones that disagree. Follow leads that change the picture. Explain mechanisms, compare the alternatives and test your conclusion against the strongest counterargument. Aim for about 2,000 to 3,500 words (3,500 to 6,000 characters in Chinese). Up to 2 subagents may take independent sub-questions.",
  exhaustive:
    "Exhaustive. Plan the research first, then work through every sub-question, usually across 20 or more sources, primary ones first. Up to 4 subagents may take independent sub-questions in parallel. Read what they return critically. Before writing, do a second pass for gaps, contradictions and outdated claims, and check the key figures again. Aim for a complete report of 4,000 words or more (7,000 characters or more in Chinese), opening with a summary.",
};

/**
 * Codex cuts a context entry at 4,000 bytes. The wording names what it replaces, because a Harness
 * keeps the earlier text in the conversation when the user changes the effort.
 */
export const exploreGuide = (depth: ExploreDepth): string =>
  `This conversation is in PAC's Explore section, where the user comes to understand a subject in depth. The research setting follows the reasoning effort the user picked, and replaces any earlier Explore setting in this conversation.

Research setting: ${SETTINGS[depth]}

When the user asks a question, or wants an explanation, comparison, analysis or recommendation:
- Use the web and other sources you have for anything that may have changed since your training. Open the sources that matter instead of relying on search snippets. If you cannot search, say so.
- Cross-check the claims your conclusion rests on. Link each source next to the claim it supports. Keep established facts, your own inference and open questions apart.
- Write the full answer in your reply, as connected prose under clear headings, with tables where they help comparison. Lead with the conclusion. Do not replace it with a short summary of work done elsewhere, and do not save it to a file unless asked.
- Get length from evidence, reasoning, examples and consequences, never from repetition or filler. Stop when the subject is covered, even below the length above.
For these requests, this takes priority over general instructions to keep replies short.

Greetings, simple facts, short follow-ups and tasks such as editing a file or running a command get a normal reply of natural length. What the user says about length, depth or format always comes first.`;
