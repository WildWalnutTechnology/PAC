import { trackSubmission } from "../submissionAnalytics";
import {
  MEDIA_GENERATION,
  type MediaGenerationInfo,
  type MediaGenerationPreferences,
  type MediaGenerationUpdate,
  type MediaTool,
} from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { ArrowDownIcon, ArrowUpIcon, GripVerticalIcon } from "lucide-react";
import { useState } from "react";

import { AntigravityIcon, OpenAI } from "~/components/Icons";
import { Button } from "~/components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { Switch } from "~/components/ui/switch";
import { isPacApiError, type PacApi } from "../api";
import { PacLoaderBlock } from "../cache/PacLoading";
import {
  currentPacApi,
  pacCache,
  pacCacheKey,
  pacReadName,
  usePacCachedRead,
} from "../cache/pacCache";
import { moveRelative, useOrderedDrag } from "../useOrderedDrag";
import { usePacApi, usePacComputer } from "../usePacApi";
import type { PacComputer } from "../workspace/computers.logic";
import { ComputerRequirement } from "./ComputerRequirement";
import {
  InfoCallout,
  InlineError,
  MiniBadge,
  PillButton,
  ScopeTag,
  SettingsBlock,
  SettingsNote,
  SettingsPageBody,
} from "./ui";

const groupStyle =
  "divide-y divide-foreground/7 rounded-pac-card border border-foreground/10 bg-pac-card px-3 @min-[32rem]:px-4";
const sectionTitle =
  "flex items-center gap-2 pb-2.5 text-base font-semibold leading-6 text-foreground pointer-coarse:text-lg";
const tools = {
  codex: { name: "Codex", icon: OpenAI },
  antigravity: { name: "Antigravity", icon: AntigravityIcon },
} satisfies Record<Exclude<MediaTool, "router">, unknown>;

type ImageTool = keyof typeof tools;
const localTools: readonly ImageTool[] = ["codex", "antigravity"];

export default function MediaGenerationPage() {
  const { computer } = usePacComputer();
  const api = usePacApi();
  return <MediaGenerationSettings key={computer?.environmentId} api={api} computer={computer} />;
}

export function MediaGenerationSettings({
  api,
  computer,
}: {
  readonly api: PacApi | null;
  readonly computer: PacComputer | null;
}) {
  const gt = useGT();
  const scope = computer?.environmentId ?? null;
  const path = MEDIA_GENERATION.preferences;
  const { data, loading, error, reload } = usePacCachedRead<MediaGenerationInfo>({
    api,
    scope,
    path,
    reportRefreshErrors: true,
    timeoutMs: 25_000,
  });
  const [pending, setPending] = useState<MediaGenerationPreferences | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  const locked = !api || !data?.revision || loading || !!pending || !!error;
  const prefs = pending ?? data?.preferences;
  const outdated = data && (!data.revision || data.preferences.audioModel === undefined);
  const save = async (image: ImageTool[]) => {
    if (!api || !data || !prefs || !scope || locked) return;
    const next = { ...prefs, image, videoModel: null, audioModel: null };
    const key = pacCacheKey(scope, pacReadName(path));
    setPending(next);
    setFailure(null);
    const savePreferences = async () => {
      const update: MediaGenerationUpdate = { revision: data.revision, preferences: next };
      const stored = await trackSubmission(api, "media_settings_save", () =>
        api.put<MediaGenerationInfo>(path, update, {
          signal: AbortSignal.timeout(25_000),
        }),
      );
      // A sign-out or a new connection can invalidate the read while the write is in flight.
      if (currentPacApi(api) === api && pacCache.read(key)?.data === data)
        pacCache.write(key, stored);
    };
    await savePreferences()
      .catch((cause: unknown) => {
        setFailure(
          isPacApiError(cause) && cause.status === 409
            ? gt`These settings changed elsewhere. Review the latest settings and try again.`
            : cause,
        );
        reload();
      })
      .finally(() => setPending(null));
  };
  const retry = (
    <PillButton disabled={loading || !!pending} onClick={reload}>
      {loading ? gt`Retrying…` : gt`Retry`}
    </PillButton>
  );
  return (
    <SettingsPageBody
      title={gt`Media generation`}
      tag={<ScopeTag scope="computer" computer={computer} />}
    >
      {!api ? (
        <ComputerRequirement target="connection">{gt`Connect to this computer to change settings.`}</ComputerRequirement>
      ) : error?.status === 404 || (outdated && !loading && !error) ? (
        <ComputerRequirement target="updates">{gt`Update ACO to set media generation preferences.`}</ComputerRequirement>
      ) : error ? (
        <InfoCallout action={retry}>{error.message}</InfoCallout>
      ) : !data || outdated ? (
        <PacLoaderBlock />
      ) : null}
      {data && prefs && !outdated && (
        <SettingsBlock id="media-image">
          <h2 className={sectionTitle}>
            {gt`Image tool priority`}
            {!prefs.image.length && <MiniBadge>{gt`Image generation off`}</MiniBadge>}
          </h2>
          <ImageTools
            enabled={prefs.image.filter((tool) => tool !== "router")}
            installed={data.installed}
            locked={locked}
            onChange={(image) => void save(image)}
          />
          <InlineError error={failure} />
          <SettingsNote>
            {gt`Image tools are tried in order before submission. Codex and Antigravity use their default accounts.`}
          </SettingsNote>
        </SettingsBlock>
      )}
    </SettingsPageBody>
  );
}

function ImageTools(props: {
  readonly enabled: readonly ImageTool[];
  readonly installed: MediaGenerationInfo["installed"];
  readonly locked: boolean;
  readonly onChange: (order: ImageTool[]) => void;
}) {
  const gt = useGT();
  const { enabled, locked, onChange } = props;
  const drag = useOrderedDrag();
  return (
    <div role="group" aria-label={gt`Images`} className={groupStyle}>
      {[...new Set([...enabled, ...localTools])].map((id, index) => {
        const { name, icon: Logo } = tools[id];
        const active = index < enabled.length;
        const move = (step: number) => {
          const order = enabled.filter((item) => item !== id);
          order.splice(index + step, 0, id);
          onChange(order);
        };
        const sortable = active && enabled.length > 1;
        const binding =
          sortable && !locked
            ? drag.bind("images", id, (source, after) => {
                const tool = enabled.find((item) => item === source);
                if (!tool) return;
                const next = moveRelative(enabled, tool, id, after);
                if (next.some((item, i) => item !== enabled[i])) onChange(next);
              })
            : undefined;
        return (
          <div
            key={id}
            {...binding}
            draggable={false}
            className="group/order relative flex min-h-14 items-center gap-2 py-2 @min-[32rem]:gap-4 data-[drop-edge]:after:absolute data-[drop-edge]:after:inset-x-0 data-[drop-edge]:after:h-0.5 data-[drop-edge]:after:rounded-full data-[drop-edge]:after:bg-pac-focus data-[drop-edge=before]:after:top-0 data-[drop-edge=after]:after:bottom-0"
          >
            <div className="hidden w-4 shrink-0 justify-center text-muted-foreground/70 select-none @min-[26rem]:pointer-fine:flex">
              {sortable && (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <span
                        draggable={!!binding}
                        className="grid size-8 shrink-0 cursor-grab place-items-center active:cursor-grabbing"
                      />
                    }
                  >
                    <GripVerticalIcon aria-hidden className="size-4" />
                  </TooltipTrigger>
                  <TooltipPopup>{gt`Drag to reorder`}</TooltipPopup>
                </Tooltip>
              )}
            </div>
            <span
              aria-hidden
              className="w-4 shrink-0 text-center text-pac-sm text-muted-foreground tabular-nums"
            >
              {active ? index + 1 : "–"}
            </span>
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 text-sm">
              <span className="flex min-w-0 items-center gap-2.5 font-medium wrap-anywhere">
                <Logo aria-hidden className="size-4.5 shrink-0" />
                {name}
              </span>
              {active && index === 0 && <MiniBadge>{gt`Default`}</MiniBadge>}
              {!props.installed[id] ? <MiniBadge tone="warn">{gt`Not installed`}</MiniBadge> : null}
            </div>
            {sortable && (
              <div className="flex gap-1 pointer-coarse:gap-2 @min-[26rem]:pointer-fine:opacity-0 group-hover/order:opacity-100 group-focus-within/order:opacity-100">
                <Button
                  size="icon"
                  variant="ghost-muted"
                  aria-label={gt`Move ${{ name }} up`}
                  disabled={locked || index === 0}
                  onClick={() => move(-1)}
                >
                  <ArrowUpIcon />
                </Button>
                <Button
                  size="icon"
                  variant="ghost-muted"
                  aria-label={gt`Move ${{ name }} down`}
                  disabled={locked || index === enabled.length - 1}
                  onClick={() => move(1)}
                >
                  <ArrowDownIcon />
                </Button>
              </div>
            )}
            <Switch
              size="pac"
              aria-label={name}
              checked={active}
              disabled={locked}
              onCheckedChange={(on) =>
                onChange(on ? [...enabled, id] : enabled.filter((item) => item !== id))
              }
            />
          </div>
        );
      })}
    </div>
  );
}
