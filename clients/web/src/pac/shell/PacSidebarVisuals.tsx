import { useGT } from "gt-react";
import {
  BotIcon,
  CrownIcon,
  EllipsisIcon,
  GitForkIcon,
  MessageSquareDashedIcon,
  MessageSquarePlusIcon,
} from "lucide-react";
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
} from "react";

import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import type { SidebarProviderEntry } from "~/components/sidebar/SidebarThreadRow";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "~/components/ui/menu";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";

import { ComputerIcon, PlusIcon } from "./icons";
import { pacConnectionTone, usePacConnectionLabel } from "./PacComputerFilter";
import type { PacComputer, PacModelKind, PacSidebarThread } from "./workspaceSidebar.logic";
import "./pacWorkspaceFolder.css";

const OS_LABELS: Readonly<Record<string, string>> = {
  darwin: "macOS",
  linux: "Linux",
  windows: "Windows",
};

const PIP_CLASS: Record<ReturnType<typeof pacConnectionTone>, string> = {
  connected: "bg-pac-ok",
  connecting: "bg-pac-warn",
  checking: "bg-pac-warn",
  "check-failed": "bg-pac-warn",
  unverified: "bg-pac-dim",
  offline: "bg-pac-dim",
};

/** Strictly monochrome (`currentColor`) model mark for main sessions and curved branches. */
export function PacModelIcon(props: {
  readonly kind: PacModelKind;
  readonly size?: number;
  readonly className?: string;
}) {
  const size = props.size ?? 14;
  const baseClass = cn("shrink-0", props.className);
  switch (props.kind) {
    case "claude":
      return (
        <svg
          aria-hidden
          width={size}
          height={size}
          viewBox="0 0 256 257"
          fill="currentColor"
          className={baseClass}
          data-pac-model="claude"
        >
          <path d="m50.228 170.321 50.357-28.257.843-2.463-.843-1.361h-2.462l-8.426-.518-28.775-.778-24.952-1.037-24.175-1.296-6.092-1.297L0 125.796l.583-3.759 5.12-3.434 7.324.648 16.202 1.101 24.304 1.685 17.629 1.037 26.118 2.722h4.148l.583-1.685-1.426-1.037-1.101-1.037-25.147-17.045-27.22-18.017-14.258-10.37-7.713-5.25-3.888-4.925-1.685-10.758 7-7.713 9.397.649 2.398.648 9.527 7.323 20.35 15.75L94.817 91.9l3.889 3.24 1.555-1.102.195-.777-1.75-2.917-14.453-26.118-15.425-26.572-6.87-11.018-1.814-6.61c-.648-2.723-1.102-4.991-1.102-7.778l7.972-10.823L71.42 0 82.05 1.426l4.472 3.888 6.61 15.101 10.694 23.786 16.591 32.34 4.861 9.592 2.592 8.879.973 2.722h1.685v-1.556l1.36-18.211 2.528-22.36 2.463-28.776.843-8.1 4.018-9.722 7.971-5.25 6.222 2.981 5.12 7.324-.713 4.73-3.046 19.768-5.962 30.98-3.889 20.739h2.268l2.593-2.593 10.499-13.934 17.628-22.036 7.778-8.749 9.073-9.657 5.833-4.601h11.018l8.1 12.055-3.628 12.443-11.342 14.388-9.398 12.184-13.48 18.147-8.426 14.518.778 1.166 2.01-.194 30.46-6.481 16.462-2.982 19.637-3.37 8.88 4.148.971 4.213-3.5 8.62-20.998 5.184-24.628 4.926-36.682 8.685-.454.324.519.648 16.526 1.555 7.065.389h17.304l32.21 2.398 8.426 5.574 5.055 6.805-.843 5.184-12.962 6.611-17.498-4.148-40.83-9.721-14-3.5h-1.944v1.167l11.666 11.406 21.387 19.314 26.767 24.887 1.36 6.157-3.434 4.86-3.63-.518-23.526-17.693-9.073-7.972-20.545-17.304h-1.36v1.814l4.73 6.935 25.017 37.59 1.296 11.536-1.814 3.76-6.481 2.268-7.13-1.297-14.647-20.544-15.1-23.138-12.185-20.739-1.49.843-7.194 77.448-3.37 3.953-7.778 2.981-6.48-4.925-3.436-7.972 3.435-15.749 4.148-20.544 3.37-16.333 3.046-20.285 1.815-6.74-.13-.454-1.49.194-15.295 20.999-23.267 31.433-18.406 19.702-4.407 1.75-7.648-3.954.713-7.064 4.277-6.286 25.47-32.405 15.36-20.092 9.917-11.6-.065-1.686h-.583L44.07 198.125l-12.055 1.555-5.185-4.86.648-7.972 2.463-2.593 20.35-13.999-.064.065Z" />
        </svg>
      );
    case "gemini":
      return (
        <svg
          aria-hidden
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="currentColor"
          className={baseClass}
          data-pac-model="gemini"
        >
          <path d="M12 1.5c.6 5.2 4.8 9.4 10 10-5.2.6-9.4 4.8-10 10-.6-5.2-4.8-9.4-10-10 5.2-.6 9.4-4.8 10-10Z" />
        </svg>
      );
    case "openai":
      return (
        <svg
          aria-hidden
          width={size}
          height={size}
          viewBox="100 100 411 411"
          fill="currentColor"
          className={baseClass}
          data-pac-model="openai"
        >
          <path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M252.794 108.802C289.191 99.0484 326.265 110.305 351.148 135.135C385.113 126.072 422.85 134.862 449.492 161.505C476.136 188.149 484.925 225.888 475.862 259.85V259.854C500.696 284.735 511.95 321.81 502.198 358.207C492.447 394.602 464.161 421.084 430.215 430.217C421.083 464.162 394.603 492.448 358.206 502.199C321.812 511.951 284.734 500.693 259.852 475.864C225.887 484.927 188.15 476.137 161.507 449.495C134.864 422.851 126.073 385.111 135.136 351.149C110.304 326.266 99.0496 289.192 108.801 252.795C118.552 216.4 146.84 189.918 180.784 180.785C189.917 146.841 216.396 118.553 252.794 108.802ZM374.292 407.145C374.292 411.271 372.092 415.086 368.517 417.148L283.723 466.102C302.487 480.585 327.555 486.459 352.217 479.852C386.997 470.532 410.068 439.312 410.555 405.006V317.717C410.555 315.08 409.125 312.621 406.843 311.303L374.292 292.509V407.145ZM251.868 415.897C248.296 417.959 243.893 417.959 240.317 415.897L155.526 366.942C152.366 390.436 159.811 415.08 177.866 433.136H177.863C203.325 458.594 241.896 462.962 271.85 446.232L347.449 402.586C349.735 401.268 351.148 398.8 351.148 396.163V358.579L251.868 415.897ZM368.602 220.628C366.319 219.309 363.474 219.318 361.191 220.637L328.641 239.431L427.921 296.749C431.496 298.811 433.697 302.627 433.697 306.752V404.661C455.622 395.654 473.244 376.881 479.851 352.218C489.169 317.442 473.668 281.85 444.201 264.274L368.602 220.628ZM177.303 206.34C155.377 215.348 137.756 234.122 131.148 258.783C121.832 293.561 137.331 329.153 166.799 346.727L242.398 390.373C244.68 391.692 247.525 391.684 249.807 390.366L282.357 371.572L183.078 314.253C179.504 312.189 177.303 308.375 177.303 304.251V206.34ZM259.849 279.145V331.858L305.5 358.213L351.15 331.858V279.145L305.5 252.789L259.849 279.145ZM327.276 144.9C308.512 130.418 283.445 124.543 258.782 131.15C224.002 140.471 200.931 171.691 200.445 205.995V293.286C200.445 295.923 201.875 298.381 204.158 299.7L236.707 318.493V203.856C236.707 199.731 238.909 195.916 242.483 193.853L327.276 144.9ZM433.137 177.867C407.675 152.407 369.103 148.038 339.149 164.769L263.55 208.415C261.265 209.734 259.852 212.202 259.852 214.838V252.423L359.132 195.105C362.703 193.041 367.108 193.041 370.682 195.105L455.473 244.06C458.635 220.567 451.189 195.922 433.135 177.867H433.137Z"
          />
        </svg>
      );
    case "generic":
      return (
        <svg
          aria-hidden
          width={size}
          height={size}
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          className={baseClass}
          data-pac-model="generic"
        >
          <circle cx="8" cy="8" r="4.75" />
          <circle cx="8" cy="8" r="1.4" fill="currentColor" stroke="none" />
        </svg>
      );
  }
}

/** Stacked monochrome model marks when a session has involved multiple models/providers (max 3). */
export function PacModelIconStack(props: {
  readonly kinds: readonly PacModelKind[];
  readonly providerEntries?: readonly SidebarProviderEntry[] | undefined;
  readonly size?: number;
  readonly className?: string;
}) {
  const size = props.size ?? 14;
  const providers = (props.providerEntries ?? []).slice(-3);
  const overlapPx = Math.max(3, Math.round(size * 0.28));
  const nextCenterX = size - overlapPx + size / 2;
  const cutRadius = size / 2;
  const maskImage = `radial-gradient(circle at ${nextCenterX}px 50%, transparent ${cutRadius}px, black ${cutRadius + 1}px)`;

  const currentIconSizeClass = size <= 13 ? "size-3" : "size-3.5";
  const previousIconSizeClass = size <= 13 ? "size-2.5" : "size-3";

  if (providers.length > 0) {
    if (providers.length === 1) {
      const entry = providers[0]!;
      return (
        <span
          className={cn("inline-flex shrink-0 items-center justify-center", props.className)}
          style={{ width: size, height: size }}
          data-pac-provider-stack={entry.instanceId}
        >
          <ProviderInstanceIcon
            driverKind={entry.driverKind}
            displayName={entry.displayName}
            acpRegistryAgentId={entry.acpRegistryAgentId}
            acpRegistryIconUrl={entry.acpRegistryIconUrl}
            size="compact"
            iconClassName={cn(currentIconSizeClass, "text-current grayscale")}
          />
        </span>
      );
    }
    return (
      <span
        className={cn("inline-flex shrink-0 items-center", props.className)}
        data-pac-provider-stack={providers.map((entry) => entry.instanceId).join(",")}
      >
        {providers.map((entry, index) => {
          const isLast = index === providers.length - 1;
          return (
            <span
              key={entry.instanceId}
              className={cn(
                "inline-flex shrink-0 items-center justify-center",
                !isLast && "opacity-55",
              )}
              style={
                isLast
                  ? { width: size, height: size }
                  : {
                      width: size,
                      height: size,
                      marginRight: -overlapPx,
                      maskImage,
                      WebkitMaskImage: maskImage,
                    }
              }
            >
              <ProviderInstanceIcon
                driverKind={entry.driverKind}
                displayName={entry.displayName}
                acpRegistryAgentId={entry.acpRegistryAgentId}
                acpRegistryIconUrl={entry.acpRegistryIconUrl}
                size="compact"
                iconClassName={cn(
                  isLast ? currentIconSizeClass : previousIconSizeClass,
                  "text-current grayscale",
                )}
              />
            </span>
          );
        })}
      </span>
    );
  }

  const kinds = (props.kinds.length > 0 ? props.kinds : (["generic"] as const)).slice(-3);
  if (kinds.length === 1) {
    return (
      <PacModelIcon
        kind={kinds[0]!}
        size={size}
        {...(props.className !== undefined ? { className: props.className } : {})}
      />
    );
  }
  return (
    <span
      className={cn("inline-flex shrink-0 items-center", props.className)}
      data-pac-model-stack={kinds.join(",")}
    >
      {kinds.map((kind, index) => {
        const isLast = index === kinds.length - 1;
        return (
          <span
            key={kind}
            className={cn(
              "inline-flex shrink-0 items-center justify-center",
              !isLast && "opacity-55",
            )}
            style={
              isLast
                ? { width: size, height: size }
                : {
                    width: size,
                    height: size,
                    marginRight: -overlapPx,
                    maskImage,
                    WebkitMaskImage: maskImage,
                  }
            }
          >
            <PacModelIcon kind={kind} size={isLast ? size : Math.max(11, size - 1)} />
          </span>
        );
      })}
    </span>
  );
}

export async function runRowAction(action: () => Promise<void>, setBusy: (busy: boolean) => void) {
  setBusy(true);
  try {
    await action();
  } finally {
    setBusy(false);
  }
}

export function PacRowAction({
  label,
  children,
  ...button
}: ButtonHTMLAttributes<HTMLButtonElement> & { readonly label: string }) {
  return (
    <SharedTooltipTrigger
      label={label}
      render={
        <button
          type="button"
          aria-label={label}
          className="grid size-6 shrink-0 place-items-center rounded-full text-sidebar-muted-foreground outline-none hover:bg-sidebar-foreground/10 hover:text-sidebar-foreground focus-visible:bg-sidebar-foreground/10 focus-visible:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus active:bg-sidebar-foreground/15"
          {...button}
        />
      }
    >
      {children}
    </SharedTooltipTrigger>
  );
}

/** Circular add control for card and Bot actions. */
export function PacPlusButton(
  props: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & {
    readonly tooltip?: ReactNode;
    readonly tooltipSide?: "top" | "bottom" | "left" | "right";
    readonly surface?: "default" | "pocket";
  },
) {
  const { tooltip, tooltipSide = "bottom", surface = "default", className, ...rest } = props;
  const button = (
    <button
      type="button"
      data-pac-plus-btn=""
      data-pac-plus-surface={surface}
      className={cn(
        "outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus",
        className,
      )}
      {...rest}
    >
      <PlusIcon size={13} />
    </button>
  );
  if (!tooltip) return button;
  return <SharedTooltipTrigger render={button} side={tooltipSide} label={tooltip} />;
}

interface ProjectAddActions<T extends PacSidebarThread> {
  readonly projectTitle: string;
  readonly phoneActions?: ReactNode;
  readonly onMore?: ((point: { x: number; y: number }) => void) | undefined;
  readonly onNewConversation?: (() => void) | undefined;
  readonly threads: readonly T[];
  readonly onFork?: ((thread: T) => void) | undefined;
  readonly onNewQuickChat?: (() => void) | undefined;
  /** Work list only: a Bot that works in this workspace. */
  readonly onLead?: (() => void) | undefined;
  readonly hasLead?: boolean | null;
  readonly onNewBot?: (() => void) | undefined;
}

export function PacProjectAddMenu<T extends PacSidebarThread>(props: ProjectAddActions<T>) {
  const gt = useGT();
  const triggerLabel = gt`Add to ${{ project: props.projectTitle }}`;
  const pendingMenu = useRef<{ x: number; y: number } | null>(null);
  return (
    <Menu
      onOpenChangeComplete={(open) => {
        // The popup restores focus when it closes. Opening the project menu any earlier
        // makes that focus change dismiss the new menu immediately.
        const point = pendingMenu.current;
        if (open || !point) return;
        pendingMenu.current = null;
        props.onMore?.(point);
      }}
    >
      {props.phoneActions ? (
        <MenuTrigger
          render={
            <button
              type="button"
              className="grid size-11 shrink-0 place-items-center rounded-full"
              aria-label={triggerLabel}
            />
          }
        >
          <span data-phone-project-add="">
            <PlusIcon size={16} />
          </span>
        </MenuTrigger>
      ) : (
        <SharedTooltipTrigger
          label={triggerLabel}
          render={
            <MenuTrigger
              render={
                <button
                  type="button"
                  data-pac-plus-btn=""
                  data-pac-plus-surface="pocket"
                  aria-label={triggerLabel}
                  className="outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
                />
              }
            />
          }
        >
          <PlusIcon size={13} />
        </SharedTooltipTrigger>
      )}
      <MenuPopup
        side="bottom"
        align="end"
        sideOffset={6}
        collisionAvoidance={props.phoneActions ? { side: "shift", align: "shift" } : undefined}
      >
        <ProjectAddItems {...props} />
        {props.onMore || props.phoneActions ? <MenuSeparator /> : null}
        {props.phoneActions}
        {props.onMore ? (
          <MenuItem
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              pendingMenu.current = { x: rect.left, y: rect.top };
            }}
          >
            <EllipsisIcon className="size-4 text-muted-foreground" />
            {gt`More actions`}
          </MenuItem>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}

function forkParents<T extends PacSidebarThread>(threads: readonly T[]) {
  return threads.filter(
    (thread) =>
      !thread.lineage?.sideChat && !thread.lineage?.parentThreadId && thread.latestRun?.runId,
  );
}

function ProjectAddItems<T extends PacSidebarThread>(props: ProjectAddActions<T>) {
  const gt = useGT();
  const parents = forkParents(props.threads);
  return (
    <>
      <MenuItem disabled={!props.onNewConversation} onClick={props.onNewConversation}>
        <MessageSquarePlusIcon className="size-4 text-muted-foreground" />
        <span>{gt`New conversation`}</span>
      </MenuItem>
      {props.onLead && (
        <MenuItem onClick={props.onLead}>
          <CrownIcon className="size-4 text-muted-foreground" />
          <span>
            {props.hasLead === null
              ? gt`Supervisor bot`
              : props.hasLead
                ? gt`Change supervisor`
                : gt`Create a supervisor`}
          </span>
        </MenuItem>
      )}
      {props.onNewBot ? (
        <MenuItem onClick={props.onNewBot}>
          <BotIcon className="size-4 text-muted-foreground" />
          <span>{gt`New bot`}</span>
        </MenuItem>
      ) : null}
      <MenuSub>
        <MenuSubTrigger disabled={!props.onFork || parents.length === 0}>
          <GitForkIcon className="size-4 text-muted-foreground" />
          <span>{gt`New sub-conversation`}</span>
        </MenuSubTrigger>
        <MenuSubPopup>
          {parents.map((thread) => (
            <MenuItem key={thread.id} onClick={() => props.onFork?.(thread)}>
              <span className="max-w-64 whitespace-normal wrap-anywhere">{thread.title}</span>
            </MenuItem>
          ))}
        </MenuSubPopup>
      </MenuSub>
      <MenuItem disabled={!props.onNewQuickChat} onClick={props.onNewQuickChat}>
        <MessageSquareDashedIcon className="size-4 text-muted-foreground" />
        <span>{gt`Go to temporary chat`}</span>
      </MenuItem>
    </>
  );
}

export interface PacFolderComputerItem {
  readonly id: string;
  readonly label: string;
  readonly isLocal: boolean;
  readonly machine: PacComputer["machine"];
  readonly phase: PacComputer["phase"];
  readonly os: string | null;
  readonly sshCloudName?: string | undefined;
}

/** Circular computer icon(s) with online status pip, hover fan-out, and floating PAC Paper tooltip. */
export function PacComputerCircles(props: {
  readonly items: readonly PacFolderComputerItem[];
  readonly dataProjectDevice?: boolean | undefined;
}) {
  const gt = useGT();
  const connectionLabel = usePacConnectionLabel();
  if (props.items.length === 0) return null;
  const tooltipBody = (
    <div className="flex min-w-45 flex-col gap-1.5 py-0.5">
      {props.items.map((item) => {
        const tone = pacConnectionTone(item.phase);
        const os = item.os === null ? null : (OS_LABELS[item.os] ?? null);
        const displayName = item.isLocal
          ? gt({ context: "PAC tag on the computer this App runs on" })`This computer`
          : item.label;
        const sshTag = item.sshCloudName ? " · SSH" : "";
        return (
          <div key={item.id} className="flex items-center gap-2">
            <span className="relative grid size-6 shrink-0 place-items-center rounded-full border border-border bg-sidebar text-popover-foreground">
              <ComputerIcon machine={item.machine} size={13} />
              <span
                aria-hidden
                className={cn(
                  "absolute -right-0.5 -bottom-0.5 size-2 rounded-full border border-popover",
                  PIP_CLASS[tone],
                )}
              />
            </span>
            <div className="flex min-w-0 flex-col">
              <span className="truncate text-xs font-medium text-popover-foreground">
                {displayName}
                {sshTag}
              </span>
              <span className="truncate text-2xs leading-4 text-pac-muted">
                {item.sshCloudName
                  ? gt`Controlled over SSH by the Agent of ${{ computer: item.sshCloudName }}`
                  : `${connectionLabel(item.phase)}${os ? ` · ${os}` : ""}`}
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
  return (
    <SharedTooltipTrigger
      side="right"
      label={tooltipBody}
      render={
        <span
          data-pac-computer-stack=""
          data-pac-project-device={props.dataProjectDevice ? "" : undefined}
        />
      }
    >
      {props.items.map((item) => {
        const tone = pacConnectionTone(item.phase);
        return (
          <span
            key={item.id}
            data-pac-computer-circle=""
            data-pac-offline={tone === "offline" ? "true" : undefined}
          >
            <ComputerIcon machine={item.machine} size={13} />
            <span aria-hidden data-pac-computer-pip="" className={PIP_CLASS[tone]} />
          </span>
        );
      })}
    </SharedTooltipTrigger>
  );
}

/** Fixed 24x36 S-curve bridge joining the folder tab to the atmospheric right pocket. */
export function PacFolderCurveSvg() {
  return (
    <svg
      aria-hidden
      data-pac-folder-curve=""
      viewBox="0 0 24 36"
      width="24"
      height="36"
      preserveAspectRatio="none"
    >
      <path d="M0,0 L2,0 C11,0 13,36 22,36 L24,36 L0,36 Z" fill="currentColor" />
    </svg>
  );
}

/**
 * Outer vertical session rail inside an expanded folder card, with a smoothly sliding accent pill
 * tracking whichever session row (or branch parent) is currently active.
 */
export function PacSessionRail(props: {
  readonly activeKey: string | null;
  readonly activeIsRunning?: boolean | undefined;
  readonly children: ReactNode;
}) {
  const railRef = useRef<HTMLUListElement>(null);
  const [indicator, setIndicator] = useState<{ top: number; height: number; visible: boolean }>({
    top: 0,
    height: 0,
    visible: false,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- DOM layout measurement of the active session row inside the rail.
  useLayoutEffect(() => {
    const rail = railRef.current;
    if (!rail) return;
    const activeKey = props.activeKey;
    const measure = () => {
      const target =
        activeKey !== null
          ? rail.querySelector<HTMLElement>('[data-pac-rail-active="true"]')
          : null;
      if (!target) {
        setIndicator((prev) => (prev.visible ? { ...prev, visible: false } : prev));
        return;
      }
      const railRect = rail.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      const top = Math.max(0, targetRect.top - railRect.top + 6);
      const height = Math.max(16, targetRect.height - 12);
      setIndicator((prev) =>
        prev.visible && Math.abs(prev.top - top) < 0.5 && Math.abs(prev.height - height) < 0.5
          ? prev
          : { top, height, visible: true },
      );
    };
    // A new subscription also gets an initial measurement before paint. Avoid
    // forcing layout during each project mount inside a long phone drawer.
    if (typeof ResizeObserver === "undefined" || !rail.closest("[data-phone-work-list]")) measure();
    return observeResize(rail, measure);
  }, [props.activeKey]);

  return (
    <ul ref={railRef} data-pac-session-rail="">
      <span
        aria-hidden
        data-pac-rail-indicator=""
        data-pac-running={props.activeIsRunning ? "true" : undefined}
        style={{
          top: `${indicator.top}px`,
          height: `${indicator.height}px`,
          opacity: indicator.visible ? 1 : 0,
        }}
      />
      {props.children}
    </ul>
  );
}

export interface PacBranchCurveItem {
  readonly key: string;
  readonly depth: number;
  readonly active: boolean;
  readonly hovered: boolean;
  readonly running: boolean;
}

export function pacBranchIndent(depth: number) {
  return Math.min(depth - 1, 4) * 12;
}

function branchPaths(items: readonly PacBranchCurveItem[], points: readonly number[]) {
  // Rows are in tree order. Resolve parents before sorting paths for highlight painting.
  const centers: number[] = [];
  return items.map((item, index) => {
    const y = points[index];
    if (y === undefined) return null;
    const parentY = centers[item.depth - 1];
    centers[item.depth] = y;
    const start = parentY === undefined ? 0 : parentY + 8;
    const x = 10 + pacBranchIndent(item.depth);
    const r = Math.min(8, (y - start) / 2);
    return `M ${x} ${start} L ${x} ${y - r} Q ${x} ${y} ${x + r} ${y} L ${x + 11} ${y}`;
  });
}

/**
 * Renders child fork/sub-agent rows beneath a parent session with dynamically measured smooth
 * rounded L-shaped SVG branch connectors that highlight on hover or active state.
 */
export function PacBranchConnectorList(props: {
  readonly items: readonly PacBranchCurveItem[];
  readonly children: ReactNode;
}) {
  const listRef = useRef<HTMLUListElement>(null);
  const gradId = useId();
  const [points, setPoints] = useState<readonly number[]>([]);

  const branchSignature = props.items.map((item) => item.key).join("\0");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- DOM layout measurement for pixel-aligned SVG branch curves.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const expectedKeys = branchSignature ? branchSignature.split("\0") : [];
    const measure = () => {
      if (expectedKeys.length === 0) {
        setPoints((prev) => (prev.length === 0 ? prev : []));
        return;
      }
      const listRect = list.getBoundingClientRect();
      const rows = Array.from(list.children).filter((el): el is HTMLElement => el.tagName === "LI");
      const next = rows.map((row) => {
        const rect = row.getBoundingClientRect();
        return rect.top - listRect.top + rect.height / 2;
      });
      setPoints((prev) =>
        prev.length === next.length && prev.every((v, i) => Math.abs(v - (next[i] ?? 0)) < 0.5)
          ? prev
          : next,
      );
    };
    if (typeof ResizeObserver === "undefined" || !list.closest("[data-phone-work-list]")) measure();
    return observeResize(list, measure);
  }, [branchSignature]);

  const paths = branchPaths(props.items, points);

  // Render highlighted path last so it sits cleanly above the default hairline trunk.
  const orderedIndices = props.items
    .map((item, index) => ({
      index,
      priority: item.active ? 3 : item.hovered ? 2 : item.running ? 1 : 0,
    }))
    .toSorted((a, b) => a.priority - b.priority);

  return (
    <ul ref={listRef} data-pac-branch-list="">
      {points.length > 0 && (
        <svg aria-hidden data-pac-branch-svg="">
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--color-pac-running-pink)" />
              <stop offset="100%" stopColor="var(--color-pac-running-blue)" />
            </linearGradient>
          </defs>
          {orderedIndices.map(({ index }) => {
            const item = props.items[index];
            const path = paths[index];
            if (!item || !path) return null;
            const highlight = item.active
              ? item.running
                ? "running"
                : "active"
              : item.hovered
                ? "hover"
                : item.running
                  ? "running"
                  : undefined;
            return (
              <path
                key={item.key}
                data-pac-branch-path=""
                data-pac-highlight={highlight}
                stroke={highlight === "running" ? `url(#${gradId})` : undefined}
                d={path}
              />
            );
          })}
        </svg>
      )}
      {props.children}
    </ul>
  );
}
