import { type Msg, msg, useGT, useMessages } from "gt-react";
import { useNavigate } from "@tanstack/react-router";

import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";

import { pacPagePath } from "../pages.logic";
import { type BotModelBlock, botModelOfKey, type BotModelOption } from "./botModels.logic";

export const BOT_MODEL_BLOCKS = {
  install: msg({ context: "a model's Harness CLI is not on this computer" })`Not installed`,
  signIn: msg({ context: "a model's Harness CLI needs a sign-in" })`Not signed in`,
  checking: msg({ context: "a model's Harness is being checked" })`Checking…`,
  unavailable: msg({ context: "a model cannot run on this computer" })`Unavailable`,
} as const satisfies Record<BotModelBlock, string | Msg>;

/**
 * 模型: one list of models, each with its Harness second. Models whose Harness is not installed or
 * signed in show but cannot be picked, with the way to 设置 · Harness under the list.
 */
export function BotModelSelect(props: {
  readonly options: ReadonlyArray<BotModelOption>;
  readonly value: string | null;
  readonly onChange: (option: BotModelOption) => void;
  readonly size?: "sm" | "default";
  readonly disabled?: boolean;
  /** Under the list, when some models cannot run. Off where space is tight. */
  readonly hint?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const current = botModelOfKey(props.options, props.value);
  const blockedCount = props.options.filter((option) => option.blocked).length;
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Select
        value={props.value ?? ""}
        disabled={props.disabled === true || props.options.length === 0}
        onValueChange={(key) => {
          const option = botModelOfKey(props.options, typeof key === "string" ? key : null);
          if (option && !option.blocked) props.onChange(option);
        }}
      >
        <SelectTrigger size={props.size ?? "default"} aria-label={gt`Model`}>
          <SelectValue>
            {current ? (
              <span className="flex min-w-0 items-baseline gap-2">
                <span className="truncate">{current.name}</span>
                {props.size === "sm" ? null : (
                  <span className="truncate text-xs text-muted-foreground">{current.provider}</span>
                )}
              </span>
            ) : props.options.length === 0 ? (
              gt`No models yet`
            ) : (
              gt`Choose a model`
            )}
          </SelectValue>
        </SelectTrigger>
        <SelectPopup align="end" alignItemWithTrigger={false}>
          {props.options.map((option) => (
            <SelectItem key={option.key} value={option.key} disabled={option.blocked !== undefined}>
              <span className="flex min-w-0 items-baseline gap-3">
                <span className="truncate">{option.name}</span>
                <span className="ms-auto shrink-0 text-xs text-muted-foreground">
                  {option.blocked
                    ? `${option.provider} · ${m(BOT_MODEL_BLOCKS[option.blocked])}`
                    : option.provider}
                </span>
              </span>
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      {props.hint !== false && (blockedCount > 0 || props.options.length === 0) ? (
        <p className="text-xs text-muted-foreground">
          {props.options.length === 0
            ? gt`Install an Agent tool and sign in to load its models.`
            : gt`For unavailable models, check the Agent’s installation and sign-in.`}{" "}
          <button
            type="button"
            className="underline underline-offset-2 hover:text-foreground"
            onClick={() => void navigate({ to: pacPagePath("settings", "agents/tools") })}
          >
            {gt`Settings · Models & Agents`}
          </button>
        </p>
      ) : null}
    </div>
  );
}
