import { ClaudeAI, OpenAI } from "~/components/Icons";
import { pacliModel } from "../pacliModel";

// Use the same brand and casing throughout the phone composer and picker.
export function phoneComposerModel(slug: string) {
  const model = pacliModel(slug);
  if (!model) return;
  const [family, ...parts] = model.baseName.split(" ");
  const variant = parts.map((word) => word.charAt(0) + word.slice(1).toLowerCase()).join(" ");
  const iconClass = "size-4.5 shrink-0 mx-0!";
  if (family === "CLAUDE") {
    return {
      family,
      label: variant || "Claude",
      icon: <ClaudeAI aria-hidden className={iconClass} />,
    };
  }
  if (family === "GPT") {
    return {
      family,
      label: [family, variant].filter(Boolean).join(/^\d/u.test(variant) ? "-" : " "),
      icon: <OpenAI aria-hidden className={iconClass} />,
    };
  }
  const brand = {
    DEEPSEEK: "DeepSeek",
    GEMINI: "Gemini",
    GLM: "GLM",
    GROK: "Grok",
    KIMI: "Kimi",
    MINIMAX: "MiniMax",
    QWEN: "Qwen",
  }[family ?? ""];
  if (!brand || !family) return;
  return {
    family,
    label: [brand, variant].filter(Boolean).join(" "),
    icon: <img alt="" src={model.logo} className="size-4.5 shrink-0 rounded-sm object-contain" />,
  };
}
