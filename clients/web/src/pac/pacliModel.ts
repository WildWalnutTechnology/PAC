import claude from "~/components/mcp/logos/claude.png";
import gpt from "~/components/mcp/logos/chatgpt.png";
import deepseek from "./model-logos/deepseek.png";
import gemini from "./model-logos/gemini.svg";
import glm from "./model-logos/glm.png";
import grok from "./model-logos/grok.png";
import kimi from "./model-logos/kimi.png";
import minimax from "./model-logos/minimax.png";
import qwen from "./model-logos/qwen.png";
import { pacliModelBaseName, pacliModelDisplayName } from "./pacli.logic";

const logos = new Map(
  Object.entries({ claude, deepseek, gemini, glm, gpt, grok, kimi, minimax, qwen }),
);

export function pacliModel(slug: string) {
  const id = slug.replace(/^pac-router\//u, "").toLowerCase();
  const family = /^[a-z]+/u.exec(id)?.[0];
  const logo = family && logos.get(family);
  const name = pacliModelDisplayName(slug);
  if (!logo || !name) return;
  return { name, baseName: pacliModelBaseName(slug)!, logo };
}

// Use the public ID even when a paused model is missing from the live Pi catalog.
export function awardModelName(slug: string) {
  return pacliModelBaseName(slug) ?? slug.replace(/^pac-router\//u, "").replace(/-award$/u, "");
}
