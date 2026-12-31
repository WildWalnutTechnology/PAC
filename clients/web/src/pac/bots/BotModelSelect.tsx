import { type Msg, msg } from "gt-react";
import type { BotModelBlock } from "./botModels.logic";

export const BOT_MODEL_BLOCKS = {
  install: msg({ context: "a model's Harness CLI is not on this computer" })`Not installed`,
  signIn: msg({ context: "a model's Harness CLI needs a sign-in" })`Not signed in`,
  checking: msg({ context: "a model's Harness is being checked" })`Checking…`,
  unavailable: msg({ context: "a model cannot run on this computer" })`Unavailable`,
} as const satisfies Record<BotModelBlock, string | Msg>;
