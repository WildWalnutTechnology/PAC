import { trackSubmission } from "../submissionAnalytics";
import {
  DEFAULT_MEDIA_GENERATION,
  MEDIA_GENERATION,
  type MediaGenerationBalance,
  type MediaGenerationInfo,
  type MediaGenerationPreferences,
  type MediaGenerationUpdate,
  type MediaKind,
  type MediaTool,
} from "@t3tools/pac-contracts";
import { useGT, useLocale } from "gt-react";
import { creditFormats } from "../creditFormatting";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  GripVerticalIcon,
  WalletIcon,
  ImageIcon,
  MusicIcon,
  RefreshCwIcon,
  VideoIcon,
} from "lucide-react";
import { useId, useState } from "react";

import { AntigravityIcon, OpenAI } from "~/components/Icons";
import { Button } from "~/components/ui/button";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "~/components/ui/combobox";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { Switch } from "~/components/ui/switch";
import { useStableCallback } from "~/hooks/useStableCallback";
import { ensureLocalApi } from "~/localApi";
import { usePacSnapshot } from "../account/pacAccountStore";
import { CreditRing, creditSummary, useBalanceRefresh } from "../memory/MemoryBalance";
import { useRouterBalance } from "../memory/PacRouterUsage";
import { PAC_WEBSITE_URL } from "../website";
import { PacliIcon } from "../PacliIcon";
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
  SettingsLine,
  SettingsNote,
  SettingsPageBody,
} from "./ui";

const router = "PaxAI";
const groupStyle =
  "divide-y divide-foreground/7 rounded-pac-card border border-foreground/10 bg-pac-card px-3 @min-[32rem]:px-4";
const sectionTitle =
  "flex items-center gap-2 pb-2.5 text-base font-semibold leading-6 text-foreground pointer-coarse:text-lg";
const tools = {
  codex: { name: "Codex", icon: OpenAI },
  antigravity: { name: "Antigravity", icon: AntigravityIcon },
  router: { name: router, icon: PacliIcon },
} satisfies Record<MediaTool, unknown>;

const modelNames = new Map([
  ["gemini-nano-banana-3", "Gemini Nano Banana 3"],
  ["wan2.7-image", "Wan 2.7 Image"],
  ["wan2.7-image-pro", "Wan 2.7 Image Pro"],
  ["gemini-2.5-flash-image", "Gemini 2.5 Flash Image"],
  ["qwen-image-2.1-pro", "Qwen Image 2.1 Pro"],
  ["qwen-image-2.1-turbo", "Qwen Image 2.1 Turbo"],
  ["seedream-4.0", "Seedream 4.0"],
  ["seedream-5.5", "Seedream 5.5"],
  ["seedream-5.0-pro", "Seedream 5.0 Pro"],
  ["gemini-3-pro-image", "Gemini 3 Pro Image"],
  ["gemini-3.1-flash-image", "Gemini 3.1 Flash Image"],
  ["gpt-image-2.6-flare", "GPT Image 2.6 Flare"],
  ["gpt-image-2.6-sunburst", "GPT Image 2.6 Sunburst"],
  ["muse-image-2", "Muse Image 2"],
  ["veo-3.1-lite", "Veo 3.1 Lite"],
  ["veo-3.1-fast", "Veo 3.1 Fast"],
  ["veo-3.1", "Veo 3.1"],
  ["wan2.6-video", "Wan 2.6 Video"],
  ["seedance-2.5-flash", "Seedance 2.5 Flash"],
  ["muse-video-2", "Muse Video 2"],
  ["happywan", "HappyWan"],
  ["happywan-prime", "HappyWan Prime"],
  ["seedance-2.5", "Seedance 2.5"],
  ["wan3.0-video", "Wan 3.0 Video"],
  ["suno-v6.1", "Suno v6.1"],
  ["minimax-music3", "MiniMax Music 3.0"],
]);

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
  const [failure, setFailure] = useState<{ kind: MediaKind | "priority"; cause: unknown } | null>(
    null,
  );
  const locked = !api || !data?.revision || loading || !!pending || !!error;
  const prefs = pending ?? data?.preferences;
  const outdated = data && (!data.revision || data.preferences.audioModel === undefined);
  // A failed catalog read says nothing about the availability of a saved model.
  const models = api && !error && data?.routerAvailable ? data.models : null;
  const save = async (kind: MediaKind, change: Partial<MediaGenerationPreferences>) => {
    if (!api || !data || !prefs || !scope || locked) return;
    const next = { ...prefs, ...change };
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
        setFailure({
          kind: change.image ? "priority" : kind,
          cause:
            isPacApiError(cause) && cause.status === 409
              ? gt`These settings changed elsewhere. Review the latest settings and try again.`
              : cause,
        });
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
      description={
        data &&
        !outdated && (
          <span className="block text-balance text-pac-sm">{gt`Agents ask for approval before generating media. ${{ router }} uses API credit.`}</span>
        )
      }
    >
      {data &&
        api &&
        scope &&
        !outdated &&
        !loading &&
        !error &&
        (data.billingSource === "pac" ? (
          <PacCredit />
        ) : data.billingSource === "sunra" ? (
          <PersonalCredit api={api} scope={scope} />
        ) : data.billingSource === "none" ? (
          <CreditLine source="none" />
        ) : null)}
      {!api ? (
        <ComputerRequirement target="connection">{gt`Connect to this computer to change settings.`}</ComputerRequirement>
      ) : error?.status === 404 || (outdated && !loading && !error) ? (
        <ComputerRequirement target="updates">{gt`Update ACO to set media generation preferences.`}</ComputerRequirement>
      ) : error ? (
        <InfoCallout action={retry}>{error.message}</InfoCallout>
      ) : !data || outdated ? (
        <PacLoaderBlock page />
      ) : !data.routerAvailable ? (
        <InfoCallout action={retry}>
          {gt`Could not load the ${{ router }} model list. Your selections are saved, but availability could not be verified.`}
        </InfoCallout>
      ) : null}
      {data && prefs && !outdated && (
        <>
          <SettingsBlock>
            <h2 className={sectionTitle}>{gt`${{ router }} models`}</h2>
            <div className={groupStyle}>
              {prefs.image.includes("router") && (
                <SettingsBlock id="media-image">
                  <ModelPicker
                    kind="image"
                    models={models}
                    locked={locked}
                    model={prefs.imageModel}
                    onChange={(imageModel) => void save("image", { imageModel })}
                  />
                </SettingsBlock>
              )}
              {failure?.kind === "image" && <InlineError error={failure.cause} />}
              {(["video", "audio"] as const).map((kind) => {
                const key = kind === "video" ? "videoModel" : "audioModel";
                return (
                  <SettingsBlock key={kind} id={`media-${kind}`}>
                    <ModelPicker
                      kind={kind}
                      models={models}
                      locked={locked}
                      model={prefs[key]}
                      onChange={(value) => void save(kind, { [key]: value || null })}
                    />
                    {failure?.kind === kind && <InlineError error={failure.cause} />}
                  </SettingsBlock>
                );
              })}
            </div>
          </SettingsBlock>
          <SettingsBlock {...(!prefs.image.includes("router") && { id: "media-image" })}>
            <h2 className={sectionTitle}>
              {gt`Image tool priority`}
              {!prefs.image.length && <MiniBadge>{gt`Image generation off`}</MiniBadge>}
            </h2>
            <ImageTools
              enabled={prefs.image}
              installed={data.installed}
              locked={locked}
              onChange={(image) => void save("image", { image })}
            />
            {failure?.kind === "priority" && <InlineError error={failure.cause} />}
            <SettingsNote>
              {gt`Image tools are tried in order before submission. Codex and Antigravity use their default accounts.`}
            </SettingsNote>
          </SettingsBlock>
        </>
      )}
    </SettingsPageBody>
  );
}

function PacCredit() {
  const account = useRouterBalance(true);
  const summary = account && creditSummary(account.resource);
  const quota = summary?.balance;
  return (
    <CreditLine
      source="pac"
      remainingPercent={summary?.left}
      loading={account?.resource.loading}
      reload={account?.resource.reload}
      balance={
        quota
          ? {
              state: "ready",
              availableUsd: quota.state === "exhausted" ? 0 : quota.remainingUsd,
              frozenUsd: 0,
            }
          : undefined
      }
    />
  );
}

function PersonalCredit({ api, scope }: { readonly api: PacApi; readonly scope: string }) {
  const account = usePacSnapshot()?.account;
  const { data, loading, error, reload } = usePacCachedRead<MediaGenerationBalance>({
    api,
    scope: JSON.stringify([scope, account?.status === "signed-in" ? account.user?.email : null]),
    path: MEDIA_GENERATION.balance,
    persist: false,
    reportRefreshErrors: true,
    timeoutMs: 12_000,
  });
  useBalanceRefresh(useStableCallback(reload));
  return (
    <CreditLine
      source="sunra"
      loading={loading}
      reload={reload}
      balance={error ? undefined : data}
    />
  );
}

function CreditLine({
  source,
  remainingPercent,
  balance,
  loading,
  reload,
}: {
  readonly source: NonNullable<MediaGenerationInfo["billingSource"]>;
  readonly remainingPercent?: number | undefined;
  readonly balance?: MediaGenerationBalance | undefined;
  readonly loading?: boolean | undefined;
  readonly reload?: (() => void) | undefined;
}) {
  const gt = useGT();
  const { formatCredit: formatBalance } = creditFormats(useLocale());
  const [failed, setFailed] = useState(false);
  const personal = source === "sunra";
  const openBilling = async () => {
    setFailed(false);
    try {
      await ensureLocalApi().shell.openExternal(
        personal
          ? "https://platform.sunra.ai/dashboard/billing"
          : `${PAC_WEBSITE_URL}/router?view=billing`,
      );
    } catch {
      setFailed(true);
    }
  };
  const label = personal
    ? gt`Available Sunra balance`
    : source === "pac"
      ? gt`Available PAC API credit`
      : gt`PaxAI not connected`;
  const status =
    source === "none" ? (
      gt`Only CLI tools are connected. They do not use PAC credit.`
    ) : loading ? (
      gt`Checking balance…`
    ) : balance?.state === "permission" ? (
      gt`Sunra requires the billing:read permission to show your balance.`
    ) : balance?.state === "ready" && Number.isFinite(balance.availableUsd) ? (
      <span className="flex flex-wrap items-baseline gap-x-3 gap-y-1 tabular-nums">
        <span className="text-2xl font-semibold leading-8 tracking-pac-heading text-foreground">
          {formatBalance(balance.availableUsd)}
        </span>
        {balance.frozenUsd > 0 && (
          <span>{gt`Frozen ${{ amount: formatBalance(balance.frozenUsd) }}`}</span>
        )}
      </span>
    ) : (
      gt`Balance unavailable`
    );
  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-pac-card border border-foreground/6 bg-foreground/[0.035] px-4 py-4 @min-[32rem]:px-5">
        <div className="hidden size-14 shrink-0 items-center justify-center @min-[32rem]:flex">
          {source === "pac" ? (
            <CreditRing left={remainingPercent} />
          ) : (
            <span className="grid size-12 place-items-center rounded-full border border-foreground/12 bg-pac-card">
              <WalletIcon aria-hidden className="size-5" />
            </span>
          )}
        </div>
        <div className="min-w-[min(100%,9rem)] flex-1 wrap-anywhere">
          <div className="flex items-center gap-0.5 text-pac-sm font-medium text-muted-foreground">
            <span>{label}</span>
            {reload && (
              <Button
                size="icon-sm-pill"
                variant="ghost-muted"
                aria-label={gt`Refresh balance`}
                onClick={reload}
                disabled={loading}
              >
                <RefreshCwIcon
                  aria-hidden
                  className={loading ? "motion-safe:animate-spin" : undefined}
                />
              </Button>
            )}
          </div>
          <div
            role="status"
            className="flex min-h-8 items-center text-pac-sm leading-5 text-muted-foreground"
          >
            {status}
          </div>
        </div>
        <PillButton
          tone={source === "none" ? "default" : "primary"}
          onClick={() => void openBilling()}
        >
          {personal ? gt`Top up Sunra` : gt`Buy tokens`}
          <ArrowUpRightIcon aria-hidden />
        </PillButton>
      </div>
      {failed && <InlineError error={gt`Unable to open link.`} />}
    </div>
  );
}

type MediaModel = MediaGenerationInfo["models"][number];

function modelRate(gt: ReturnType<typeof useGT>, row: MediaModel, usd: Intl.NumberFormat) {
  const rate = row.price;
  const amount = rate?.usd ?? row.usdPerGeneration;
  if (amount === undefined || !Number.isFinite(amount) || amount < 0) return gt`Price unavailable`;
  const price = usd.format(amount);
  switch (rate?.unit ?? "generation") {
    case "image":
      return gt`${{ price }} per image`;
    case "imageCap":
      return gt`Up to ${{ price }} per image`;
    case "second": {
      const seconds = rate?.seconds;
      if (!seconds) return gt`${{ price }} per second`;
      const total = usd.format(amount * seconds);
      return gt`${{ price }}/s · ${{ seconds }} s ${{ total }}`;
    }
    case "generation":
      return gt`${{ price }} per generation`;
    case "unit":
      return gt`${{ price }} per billing unit`;
    case "millionTokens":
      return gt`${{ price }} per million tokens`;
    default:
      return gt`Price unavailable`;
  }
}

function ModelPicker({
  kind,
  models,
  locked,
  model,
  onChange,
}: {
  readonly kind: MediaKind;
  readonly models: MediaGenerationInfo["models"] | null;
  readonly locked: boolean;
  readonly model: string | null;
  readonly onChange: (id: string) => void;
}) {
  const gt = useGT();
  const { charge: usd } = creditFormats(useLocale());
  const selectedId = useId();
  const label =
    kind === "image" ? gt`Image model` : kind === "video" ? gt`Video model` : gt`Music model`;
  const Icon = kind === "image" ? ImageIcon : kind === "video" ? VideoIcon : MusicIcon;
  const title = (
    <span className="flex items-center gap-2.5 text-sm font-medium">
      <Icon aria-hidden className="size-4.5 shrink-0" strokeWidth={1.75} />
      {label}
    </span>
  );
  const off = kind === "video" ? gt`Video generation off` : gt`Music generation off`;
  const turnOff = kind === "video" ? gt`Turn off video generation` : gt`Turn off music generation`;
  const name = (id: string) => (id ? (modelNames.get(id) ?? id) : turnOff);
  const selected = model ? name(model) : off;
  const choices = models?.filter((row) => row.kind === kind);
  if (!choices?.some((row) => row.available)) {
    return (
      <SettingsLine
        title={title}
        description={
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-foreground">{selected}</span>
            {!choices ? (
              model && <span>{gt`Unverified`}</span>
            ) : model ? (
              <MiniBadge tone="warn">{gt`Unavailable`}</MiniBadge>
            ) : (
              <span>{gt`No models available`}</span>
            )}
          </div>
        }
        control={
          kind !== "image" && model ? (
            <PillButton disabled={locked} onClick={() => onChange("")}>
              {turnOff}
            </PillButton>
          ) : null
        }
      />
    );
  }
  const options = new Map(choices.map((row) => [row.id, row]));
  const ids = [...options.keys()];
  if (model && !options.has(model)) ids.push(model);
  if (kind !== "image") ids.unshift("");
  const available = (id: string) => !id || !!options.get(id)?.available;
  const detail = (id: string) => {
    if (!id) return null;
    const row = options.get(id);
    if (!row || !available(id)) return <MiniBadge tone="warn">{gt`Unavailable`}</MiniBadge>;
    const hold = row.price?.freezeUsd;
    return (
      <span className="block tabular-nums">
        <span>{modelRate(gt, row, usd)}</span>
        {hold !== undefined && hold > 0 && (
          <span className="block text-pac-sm text-muted-foreground">
            {gt`Temporary hold ${{ amount: usd.format(hold) }}`}
          </span>
        )}
      </span>
    );
  };
  return (
    <div className="py-1">
      <Combobox
        items={ids}
        itemToStringLabel={name}
        filter={(id, query) => {
          const term = query.trim().toLowerCase();
          return name(id).toLowerCase().includes(term) || id.toLowerCase().includes(term);
        }}
        value={model ?? ""}
        disabled={locked}
        onValueChange={(value) => {
          if (value !== null && value !== (model ?? "") && available(value)) onChange(value);
        }}
      >
        <ComboboxTrigger
          aria-label={label}
          aria-describedby={selectedId}
          className="group/model -mx-2 block w-[calc(100%+1rem)] cursor-pointer disabled:cursor-default"
        >
          <span className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 rounded-lg px-2 py-2.5 text-start group-enabled/model:hover:bg-foreground/4 group-aria-expanded/model:bg-foreground/5 @min-[36rem]:min-h-13 @min-[36rem]:grid-cols-[minmax(8rem,24%)_minmax(0,1fr)_auto]">
            {title}
            <span
              id={selectedId}
              className="col-start-1 flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-0.5 ps-7 text-sm wrap-anywhere @min-[36rem]:col-start-2 @min-[36rem]:ps-0"
            >
              <span className="min-w-0 font-medium">{selected}</span>
              <span className="max-w-full text-pac-sm text-foreground/75 @min-[36rem]:ms-auto @min-[36rem]:text-end">
                {detail(model ?? "")}
              </span>
            </span>
            <ChevronDownIcon
              aria-hidden
              className="col-start-2 row-span-2 row-start-1 size-4 text-muted-foreground @min-[36rem]:col-start-3 @min-[36rem]:row-span-1"
            />
          </span>
        </ComboboxTrigger>
        <ComboboxPopup align="end" className="w-[min(30rem,calc(100vw-1.5rem))] min-w-0">
          <ComboboxSearchInput placeholder={gt`Search`} />
          <ComboboxEmpty>{gt`No results`}</ComboboxEmpty>
          <ComboboxList>
            {(id: string) => (
              <ComboboxItem key={id} value={id} disabled={!available(id)} selectedFill={false}>
                <span className="grid size-4 shrink-0 place-items-center">
                  {id === (model ?? "") && (
                    <CheckIcon aria-hidden className="size-4 text-foreground" />
                  )}
                </span>
                <span className="flex min-h-7 min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-0.5 pointer-coarse:min-h-9">
                  <span className="min-w-0 flex-[1_1_10rem] wrap-anywhere">{name(id)}</span>
                  {id && (
                    <span className="ms-auto max-w-full text-end text-pac-sm text-muted-foreground wrap-anywhere">
                      {detail(id)}
                    </span>
                  )}
                </span>
              </ComboboxItem>
            )}
          </ComboboxList>
        </ComboboxPopup>
      </Combobox>
    </div>
  );
}

function ImageTools(props: {
  readonly enabled: readonly MediaTool[];
  readonly installed: MediaGenerationInfo["installed"];
  readonly locked: boolean;
  readonly onChange: (order: MediaTool[]) => void;
}) {
  const gt = useGT();
  const { enabled, locked, onChange } = props;
  const drag = useOrderedDrag();
  return (
    <div role="group" aria-label={gt`Images`} className={groupStyle}>
      {[...new Set([...enabled, ...DEFAULT_MEDIA_GENERATION.image])].map((id, index) => {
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
              {id === "router" ? (
                <span className="text-pac-sm text-muted-foreground">{gt`API credit`}</span>
              ) : !props.installed[id] ? (
                <MiniBadge tone="warn">{gt`Not installed`}</MiniBadge>
              ) : null}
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
