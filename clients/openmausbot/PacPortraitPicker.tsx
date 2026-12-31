import { pacLabel } from "./PacLabels";
import { useState } from "react";
import { spiritOf, spirits } from "@/pac-mascot/appearance";
import { avatarForStyle, saveAvatarChoice } from "@/pac-mascot/avatarLooks";
import { CAST_IDS, CastAvatar } from "@/pac-mascot/cast/CastAvatar";
import { castOf } from "@/pac-mascot/casts";
import { PortraitAvatar } from "@/pac-mascot/portrait/PortraitAvatar";
import { portraitHairColor, withPortraitHair } from "@/pac-mascot/portraits";
import { cn } from "@/lib/cn";
import type { Bot } from "@/state/store";
import type { AvatarPatch } from "@/components/avatar-editing";
import {
  PAC_HAIR_COLORS,
  originalLook,
  pacName,
  pacPortraits,
  PacPortraitSvg,
  usePacAvatarStyle,
  usePacSavedLook,
} from "./PacAvatar";

let nextRequest = 0;
export async function saveLook(id: string, value: string) {
  const requestId = String(++nextRequest);
  return new Promise<boolean>((resolve) => {
    function finish(ok: boolean) {
      window.clearTimeout(timer);
      window.removeEventListener("message", receive);
      resolve(ok);
    }
    function receive(event: MessageEvent) {
      if (
        event.source === window.parent &&
        event.data?.source === "pac" &&
        event.data.type === "avatar-saved" &&
        event.data.requestId === requestId
      )
        finish(event.data.ok === true);
    }
    const timer = window.setTimeout(() => finish(false), 15000);
    window.addEventListener("message", receive);
    window.parent.postMessage(
      { source: "pac-omb", type: "save-avatar", id, value, requestId },
      "*",
    );
  });
}

export function useLookEditor(
  bot: Bot,
  onPatch: (patch: AvatarPatch) => void,
  draft?: string,
  onDraft?: (value: string) => void,
) {
  const style = usePacAvatarStyle();
  const saved = usePacSavedLook(bot.id);
  const current = draft || saved || originalLook(bot);
  const selected = avatarForStyle(style, bot.id, current);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  async function choose(spec: string) {
    const value = saveAvatarChoice(current, spec);
    if (onDraft) onDraft(value);
    else {
      setSaving(true);
      const ok = await saveLook(bot.id, value);
      setSaving(false);
      setFailed(!ok);
      if (!ok) return;
    }
    if (bot.avatarUrl && bot.avatarCrop !== "mascot") onPatch({ avatarCrop: "mascot" });
  }
  return {
    style,
    selected,
    choose,
    saving,
    failed,
    reset: () => choose(avatarForStyle(style, bot.id)),
  };
}

function roleButtonClass(selected: boolean) {
  return cn(
    "flex h-[58px] items-center justify-center rounded-xl border disabled:opacity-50",
    selected ? "border-ink/50 bg-ink/[0.08]" : "border-transparent hover:bg-ink/[0.05]",
  );
}

const spiritNames = {
  ghost: "Ghost",
  cloud: "Cloud",
  droplet: "Droplet",
  triangle: "Rice ball",
  octopus: "Octopus",
  jellyfish: "Jellyfish",
  circle: "Bubble",
  diamond: "Diamond",
  squircle: "Squircle",
  capsule: "Capsule",
  hexagon: "Hexagon",
  pebble: "Pebble",
  spark: "Spark",
  pentagon: "Pentagon",
  flower: "Flower",
} as const;

type LookTab = "bot" | "portrait" | "spirit";

function tabLabel(tab: LookTab) {
  if (tab === "bot") return pacLabel("Robots");
  if (tab === "spirit") return pacLabel("Spirits");
  return pacLabel("Portraits");
}

export function PacLookPicker({
  editor,
  busy: disabled,
}: {
  editor: ReturnType<typeof useLookEditor>;
  busy: boolean;
}) {
  const { selected, choose, saving, failed } = editor;
  const busy = disabled || saving;
  const [tab, setTab] = useState<LookTab>(() =>
    spiritOf(selected) ? "spirit" : castOf(selected) ? "bot" : "portrait",
  );
  const hairColor = portraitHairColor(selected);
  const selectedIndex = pacPortraits.findIndex((p) => p.spec === selected.split("@")[0]);
  const alert = failed && (
    <div role="alert" className="mb-2 text-[13px] text-ink">
      {pacLabel("Could not save avatar. Try again.")}
    </div>
  );
  const tabs = (
    <div data-pac-look-tabs="" className="mb-2 flex gap-1">
      {(["bot", "portrait", "spirit"] as const).map((id) => (
        <button
          key={id}
          type="button"
          aria-pressed={tab === id}
          onClick={() => setTab(id)}
          className={cn(
            "rounded-lg px-2 py-1 text-[13px]",
            tab === id ? "bg-ink/[0.08] font-medium text-ink" : "text-ink-secondary hover:text-ink",
          )}
        >
          {tabLabel(id)}
        </button>
      ))}
    </div>
  );
  if (tab === "bot")
    return (
      <div>
        {alert}
        {tabs}
        <div data-pac-cast-picker="" className="grid grid-cols-5 gap-1.5">
          {CAST_IDS.map((character) => {
            const name = pacName(character);
            const spec = "cast:" + character;
            return (
              <button
                type="button"
                key={character}
                disabled={busy}
                aria-pressed={selected === spec}
                aria-label={name}
                onClick={() => void choose(spec)}
                data-pac-look-tile=""
                className={roleButtonClass(selected === spec)}
              >
                <CastAvatar
                  character={character}
                  label={name}
                  size={42}
                  motion={false}
                  interactive={false}
                />
              </button>
            );
          })}
        </div>
      </div>
    );
  if (tab === "spirit")
    return (
      <div>
        {alert}
        {tabs}
        <div data-pac-spirit-picker="" className="grid grid-cols-3 gap-1.5">
          {spirits.map((spirit) => {
            const name = pacLabel(spiritNames[spirit.id]);
            return (
              <button
                key={spirit.id}
                type="button"
                disabled={busy}
                aria-pressed={selected === spirit.spec}
                aria-label={name}
                onClick={() => void choose(spirit.spec)}
                data-pac-look-tile=""
                className={roleButtonClass(selected === spirit.spec)}
              >
                <PortraitAvatar
                  bot={{ botId: spirit.spec, name, avatar: spirit.spec }}
                  size={52}
                  motion={false}
                  interactive={false}
                />
              </button>
            );
          })}
        </div>
      </div>
    );
  const groups = [
    {
      label: pacLabel("Personal roles"),
      items: pacPortraits
        .map((portrait, index) => ({ portrait, index }))
        .filter(({ portrait }) => !portrait.profession.startsWith("org_")),
    },
    {
      label: pacLabel("Company roles"),
      items: pacPortraits
        .map((portrait, index) => ({ portrait, index }))
        .filter(({ portrait }) => portrait.profession.startsWith("org_")),
    },
  ];

  return (
    <div data-pac-portrait-picker="">
      {alert}
      {tabs}
      <div className="flex flex-wrap items-center justify-center gap-2 px-1 pb-3 pt-0.5">
        <span className="mr-1 text-[12px] text-ink-tertiary">{pacLabel("Hair")}</span>
        <button
          type="button"
          disabled={busy}
          aria-pressed={!hairColor}
          aria-label={pacLabel("Default hair color")}
          onClick={() => void choose(withPortraitHair(selected.split("@")[0]!, undefined))}
          className={cn(
            "size-5 rounded-full border border-ink/20 bg-gradient-to-br from-[#a67b60] to-[#5c4644] disabled:opacity-50",
            !hairColor && "ring-2 ring-ink/80 ring-offset-2 ring-offset-menu",
          )}
        />
        {PAC_HAIR_COLORS.map((hex) => (
          <button
            key={hex}
            type="button"
            disabled={busy}
            aria-pressed={hairColor === hex}
            aria-label={hex}
            onClick={() => void choose(withPortraitHair(selected.split("@")[0]!, hex))}
            className={cn(
              "size-5 rounded-full disabled:opacity-50",
              hairColor === hex && "ring-2 ring-ink/80 ring-offset-2 ring-offset-menu",
            )}
            style={{ background: hex }}
          />
        ))}
      </div>

      <div className="max-h-[268px] space-y-3 overflow-y-auto overscroll-contain pr-0.5">
        {groups.map((group) => (
          <section key={group.label} aria-label={group.label}>
            <div className="px-1 pb-1.5 text-[11px] font-medium text-ink-tertiary">
              {group.label}
            </div>
            <div className="grid grid-cols-5 gap-1.5">
              {group.items.map(({ portrait, index }) => {
                const isSelected = selectedIndex === index;
                return (
                  <button
                    key={portrait.spec}
                    type="button"
                    disabled={busy}
                    aria-pressed={isSelected}
                    aria-label={portrait.name}
                    onClick={() => void choose(withPortraitHair(portrait.spec, hairColor))}
                    data-pac-look-tile=""
                    className={roleButtonClass(isSelected)}
                  >
                    <PacPortraitSvg
                      portrait={portrait}
                      hairColor={hairColor}
                      size={42}
                      animated={false}
                      trackPointer={false}
                    />
                  </button>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
