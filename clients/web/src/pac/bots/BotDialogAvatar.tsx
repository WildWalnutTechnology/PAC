import { BotAvatar, castOf, spiritOf, withPortraitHair } from "@pac/mascot";
import { useGT } from "gt-react";
import { ShuffleIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";
import { shuffleSpec } from "./botAvatar.logic";
import { hairColors } from "./portraitChoices";
import { revealAvatarChoice, type useAvatarChoices } from "./useAvatarChoices";

type Appearance = ReturnType<typeof useAvatarChoices>;

export function BotDialogPreview(props: {
  readonly seed: string;
  readonly name: string;
  readonly appearance: Appearance;
  readonly creating?: boolean;
}) {
  const gt = useGT();
  const { selected, preview } = props.appearance;
  return (
    <div role="group" aria-label={gt`Avatar preview`} className="grid shrink-0 place-items-center">
      <BotAvatar
        key={spiritOf(selected) ? "spirit" : selected}
        skin={preview}
        bot={{ botId: props.seed, name: props.name, avatar: preview.avatar }}
        size={props.creating ? 112 : 144}
        stage={Boolean(props.creating)}
        reveal={Boolean(props.creating)}
        follow
        idleTricks={false}
      />
    </div>
  );
}

export function BotDialogAvatar(props: {
  readonly appearance: Appearance;
  readonly onPick: (spec: string) => void;
  readonly onColor: (color?: string) => void;
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  const {
    robotChoices,
    portraitChoices,
    spiritChoices,
    selected: selectedSpec,
    hair,
  } = props.appearance;
  const hasTabs = robotChoices.length > 0 && portraitChoices.length > 0 && spiritChoices.length > 0;
  type AvatarTab = "robot" | "portrait" | "spirit";
  const [tab, setTab] = useState<AvatarTab>(() =>
    spiritOf(selectedSpec) ? "spirit" : castOf(selectedSpec) ? "robot" : "portrait",
  );
  const showSpirits = hasTabs && tab === "spirit";
  const showPortraits = hasTabs ? tab === "portrait" : props.appearance.handDrawn;
  const choices = hasTabs
    ? tab === "spirit"
      ? spiritChoices
      : tab === "robot"
        ? robotChoices
        : portraitChoices
    : props.appearance.choices;
  const handDrawn = showPortraits;
  const groups =
    !props.children && handDrawn
      ? [false, true].map((company) => ({
          label: company ? gt`Company roles` : gt`Personal roles`,
          choices: choices.filter((choice) => choice.company === company),
        }))
      : [{ label: "", choices }];

  return (
    <>
      <div className="flex h-6 items-center gap-1 text-sm font-medium sm:pe-8">
        {hasTabs ? (
          <div role="group" aria-label={gt`Avatar`} className="flex items-center gap-1">
            {(
              [
                ["robot", gt`Robots`],
                ["portrait", gt`Portraits`],
                ["spirit", gt`Spirits`],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={tab === id}
                onClick={() => setTab(id)}
                className="rounded-lg px-2 py-1 text-xs text-muted-foreground hover:bg-accent/50 aria-pressed:bg-accent aria-pressed:text-foreground"
              >
                {label}
              </button>
            ))}
          </div>
        ) : (
          gt`Avatar`
        )}
        {choices.length > 1 && (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  size="icon-sm-pill"
                  variant="ghost-muted"
                  aria-label={gt`Shuffle avatar`}
                  onClick={() =>
                    props.onPick(
                      shuffleSpec(
                        choices.map((c) => c.spec),
                        selectedSpec,
                      ),
                    )
                  }
                >
                  <ShuffleIcon className="size-3.5" />
                </Button>
              }
            />
            <TooltipPopup>{gt`Shuffle avatar`}</TooltipPopup>
          </Tooltip>
        )}
      </div>
      {props.children}
      <div
        role="group"
        data-pac-avatar-grid=""
        aria-label={gt`Avatar`}
        className={cn(
          "mt-3 min-w-0 overflow-y-auto overscroll-contain",
          props.children ? "max-h-[156px]" : "max-h-[252px]",
        )}
      >
        {groups.map((group) => (
          <section
            key={group.label}
            aria-label={group.label || undefined}
            className="not-first:mt-3"
          >
            {group.label && <h3 className="mb-1 text-xs text-muted-foreground">{group.label}</h3>}
            <div
              className={cn(
                "grid gap-1",
                showSpirits ? "grid-cols-3" : "grid-cols-[repeat(auto-fill,minmax(48px,1fr))]",
              )}
            >
              {group.choices.map((choice) => {
                const isSelected = selectedSpec === choice.spec;
                return (
                  <Tooltip key={choice.spec}>
                    <TooltipTrigger
                      render={
                        <button
                          type="button"
                          aria-label={choice.label}
                          ref={isSelected ? revealAvatarChoice : undefined}
                          aria-pressed={isSelected}
                          onClick={() => props.onPick(choice.spec)}
                          className={cn(
                            "grid h-12 w-full place-items-center rounded-xl transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus focus-visible:outline-none",
                            isSelected
                              ? "bg-accent/70 ring-2 ring-inset ring-pac-focus"
                              : "hover:bg-accent/50",
                          )}
                        />
                      }
                    >
                      <BotAvatar
                        skin={choice.skin ?? false}
                        bot={{
                          botId: choice.spec,
                          name: choice.label,
                          avatar: handDrawn ? withPortraitHair(choice.spec, hair) : choice.spec,
                        }}
                        size={40}
                        motion={false}
                        interactive={false}
                      />
                    </TooltipTrigger>
                    <TooltipPopup>{choice.label}</TooltipPopup>
                  </Tooltip>
                );
              })}
            </div>
          </section>
        ))}
      </div>
      {handDrawn && (
        <fieldset className="mt-4 flex min-w-0 flex-wrap items-center gap-2">
          <legend className="float-start me-1 py-0.5 text-pac-sm font-medium">{gt`Hair color`}</legend>
          {hairColors.map((color) => (
            <button
              key={color}
              type="button"
              aria-label={color}
              aria-pressed={hair === color}
              onClick={() => props.onColor(hair === color ? undefined : color)}
              className={cn(
                "size-5.5 rounded-full border border-black/15 transition-transform hover:scale-105 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus focus-visible:outline-none dark:border-white/15",
                hair === color && "ring-2 ring-inset ring-pac-focus",
              )}
              style={{ backgroundColor: color }}
            />
          ))}
          <Tooltip>
            <TooltipTrigger
              render={
                <label className="relative grid size-5.5 cursor-pointer place-items-center overflow-hidden rounded-full border border-foreground/20 bg-gradient-to-tr from-pac-running-blue via-pac-running-pink to-pac-warn transition-transform hover:scale-105 focus-within:ring-2 focus-within:ring-inset focus-within:ring-pac-focus" />
              }
            >
              <input
                type="color"
                aria-label={gt`Custom color`}
                value={hair ?? "#a67b60"}
                className="absolute inset-0 cursor-pointer opacity-0"
                onChange={(event) => props.onColor(event.target.value)}
              />
            </TooltipTrigger>
            <TooltipPopup>{gt`Custom color`}</TooltipPopup>
          </Tooltip>

          <button
            type="button"
            className="rounded px-1 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
            disabled={!hair}
            onClick={() => props.onColor()}
          >{gt`Default`}</button>
        </fieldset>
      )}
    </>
  );
}
