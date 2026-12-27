import type { EnvironmentMachineKind } from "@t3tools/contracts";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  BrainIcon,
  CheckIcon as LucideCheckIcon,
  CloudIcon,
  EllipsisIcon,
  FolderPlusIcon as LucideFolderPlusIcon,
  HardDriveIcon,
  Link2Icon,
  ListFilterIcon,
  MonitorIcon,
  PinIcon as LucidePinIcon,
  PlusIcon as LucidePlusIcon,
  SearchIcon as LucideSearchIcon,
  ServerIcon,
  SettingsIcon,
  type LucideIcon,
  type LucideProps,
} from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

import { PacMorphIcon } from "../PacMorphIcon";

function shellIcon(Icon: LucideIcon) {
  return function ShellIcon({ className = "shrink-0", size = 16, ...props }: LucideProps) {
    return <Icon aria-hidden size={size} strokeWidth={1.75} className={className} {...props} />;
  };
}

function railIcon(name: ComponentProps<typeof PacMorphIcon>["name"]) {
  return function RailIcon({
    size = 16,
    className,
  }: Pick<ComponentProps<typeof PacMorphIcon>, "size" | "className">) {
    return <PacMorphIcon name={name} size={size} className={className} />;
  };
}

// The highlight can follow a cancelled press. Only the current page gets the filled glyph.
const railOutline =
  "transition-opacity duration-130 ease-out group-aria-[current=page]/rail:opacity-0 motion-reduce:transition-none";
const railFill =
  "opacity-0 transition-opacity duration-135 ease-out group-aria-[current=page]/rail:opacity-100 motion-reduce:transition-none";

function primaryRailIcon(
  name: ComponentProps<typeof PacMorphIcon>["name"],
  outline: ReactNode,
  selected: ReactNode,
) {
  return function PrimaryRailIcon({ size }: { readonly size: number }) {
    return (
      <svg
        aria-hidden="true"
        data-pac-icon={name}
        width={size}
        height={size}
        viewBox="0 0 24 24"
        strokeWidth={1.75}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <g className={railOutline} fill="none" stroke="currentColor">
          {outline}
        </g>
        <g className={railFill} fill="currentColor">
          {selected}
        </g>
      </svg>
    );
  };
}

export const ExploreRailIcon = primaryRailIcon(
  "message-circle",
  <path d="M3.42 9.58 18.9 3.1q2.96-1.25 2.06 1.82l-4.73 15.02q-.78 2.44-2.32.42L9.79 14.5 3.35 11.7q-2.53-1.1.07-2.12Z M9.84 14.45l5.68-5.53" />,
  <>
    <path d="M2.96 8.81 18.54 2.29c2.73-1.12 4.03.17 3.23 2.91l-4.72 15.01c-.81 2.61-2.62 2.91-4.04.82l-3.36-5.02 6.68-6.48c.86-.86-.29-2.14-1.24-1.36l-7.17 5.95-5.03-1.67c-2.58-.94-2.56-2.64.07-3.64Z" />
    <path
      className="origin-[3.25px_19px] scale-x-0 transition-transform duration-120 ease-out group-aria-[current=page]/rail:scale-x-100 group-aria-[current=page]/rail:delay-40 group-aria-[current=page]/rail:duration-210 motion-reduce:transition-none"
      fill="none"
      stroke="currentColor"
      d="m3.25 18.95 2.46-2.41M6.44 21.05l1.33-1.36"
    />
  </>,
);

export const WorkspaceRailIcon = primaryRailIcon(
  "work-at-desk",
  <>
    <circle cx="8.35" cy="6.6" r="3.7" />
    <path d="M2.18 19.89v-1.47c0-3.08 2.72-5.21 6.19-5.21q.79 0 1.39.13M9.36 20.25l3.68-7.53q.43-.89 1.36-.89h6.45q1.3 0 .75 1.21l-3.46 7.21Z" />
    <path d="M6.11 20.25h14.84" />
  </>,
  <>
    <circle cx="8.35" cy="6.6" r="4.55" />
    <path d="M1.32 19.42v-.88c0-3.98 3.53-6.33 8.92-5.34l-3.9 7.97H3.2q-1.88 0-1.88-1.75Z" />
    <path
      fillRule="evenodd"
      d="m8.04 21.17 4.25-8.86q.67-1.41 2.08-1.41h6.69q2.45 0 1.42 2.23l-3.31 6.91q-.51 1.13-1.68 1.13ZM16.67 16a1.13 1.13 0 1 0-2.26 0 1.13 1.13 0 1 0 2.26 0Z"
    />
  </>,
);

export const SpaceRailIcon = primaryRailIcon(
  "layers",
  <path d="m10.4 2.7-7 3.46q-1.85.92 0 1.84l7 3.46q1.6.79 3.2 0l7-3.46q1.85-.92 0-1.84l-7-3.46q-1.6-.79-3.2 0ZM2.65 12l7.75 3.83q1.6.79 3.2 0L21.35 12M2.65 16.7l7.75 3.83q1.6.79 3.2 0l7.75-3.83" />,
  <>
    <path
      fillRule="evenodd"
      d="m10 1.92-7 3.46q-2.85 1.42 0 2.84l7 3.46q2 .99 4 0l7-3.46q2.85-1.42 0-2.84l-7-3.46q-2-.99-4 0ZM8.6 6.8 12 5.12l3.4 1.68L12 8.48Z"
    />
    <path d="m3.65 10.56 5.6 2.77q2.75 1.36 5.5 0l5.6-2.77.65.32q2.85 1.42 0 2.84l-7 3.46q-2 .99-4 0l-7-3.46q-2.85-1.42 0-2.84ZM2.65 15.55l6.6 3.26q2.75 1.36 5.5 0l6.6-3.26q2.1 1.37-.35 2.58l-7 3.46q-2 .99-4 0l-7-3.46q-2.45-1.21-.35-2.58Z" />
  </>,
);

export function BotsRailIcon({ size }: { readonly size: number }) {
  return (
    <svg
      aria-hidden="true"
      data-pac-icon="bot"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path
        d="M4.75 12.95C.45 15.85 .8 19.65 4.25 19.2C10.3 18.4 18.4 15.05 22.1 11.2"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.75}
      />
      <g className={railOutline} fill="none" stroke="currentColor">
        <path
          d="M5.1 15.65C3.2 9.95 6.05 5.5 11.4 5.5C14.95 5.5 17.65 7.65 18.6 10.95M9.1 20.95Q14.2 22.3 17.65 18.1"
          strokeWidth={1.75}
        />
        <path
          d="M7.25 9.4a0.95 0.95 0 0 1 0.95 0.95v1.6a0.95 0.95 0 0 1 -0.95 0.95a0.95 0.95 0 0 1 -0.95 -0.95v-1.6a0.95 0.95 0 0 1 0.95 -0.95ZM12.75 9.4a0.95 0.95 0 0 1 0.95 0.95v1.6a0.95 0.95 0 0 1 -0.95 0.95a0.95 0.95 0 0 1 -0.95 -0.95v-1.6a0.95 0.95 0 0 1 0.95 -0.95Z"
          fill="currentColor"
          stroke="none"
        />
      </g>
      <path
        className={railFill}
        fillRule="evenodd"
        d="M18.25 11.2C16.85 11.15 16.3 10 15.85 8.9Q15.45 8.05 13.8 7.65Q11.7 7.1 11.7 5.25C6.35 4.85 3.85 8.5 4.1 13.1Q4.2 15.25 4.95 16.7Q12.25 15.1 18.25 11.2ZM7.8 20.7Q14.5 19 19.1 15.85C18.4 21.65 12.1 23.45 7.8 20.7ZM7.25 9.3a1.025 1.025 0 0 1 1.025 1.025v1.65a1.025 1.025 0 0 1 -1.025 1.025a1.025 1.025 0 0 1 -1.025 -1.025v-1.65a1.025 1.025 0 0 1 1.025 -1.025ZM12.75 9.3a1.025 1.025 0 0 1 1.025 1.025v1.65a1.025 1.025 0 0 1 -1.025 1.025a1.025 1.025 0 0 1 -1.025 -1.025v-1.65a1.025 1.025 0 0 1 1.025 -1.025Z"
      />
      <path
        className="origin-[19.05px_5.7px] scale-0 transition-transform duration-120 group-aria-[current=page]/rail:scale-100 group-aria-[current=page]/rail:delay-40 group-aria-[current=page]/rail:duration-235 motion-reduce:transition-none"
        d="M18.702 1.652Q19.05 0.684 19.399 1.652C20.157 4.336 20.321 4.512 22.822 5.326Q23.724 5.7 22.822 6.074C20.321 6.888 20.157 7.064 19.399 9.748Q19.05 10.716 18.702 9.748C17.943 7.064 17.779 6.888 15.278 6.074Q14.376 5.7 15.278 5.326C17.779 4.512 17.943 4.336 18.702 1.652Z"
      />
    </svg>
  );
}

export const ChatsIcon = railIcon("message-circle");
export const BotsIcon = railIcon("bot");
export const WorkspaceIcon = railIcon("work-at-desk");
export const SpaceIcon = railIcon("layers");
export const FilesIcon = railIcon("folder");
export const ApplicationsIcon = railIcon("grid");
export const FolderPlusIcon = shellIcon(LucideFolderPlusIcon);
export const DesktopIcon = shellIcon(MonitorIcon);
export const MemoryIcon = shellIcon(BrainIcon);
export const GearIcon = shellIcon(SettingsIcon);
export const PlusIcon = shellIcon(LucidePlusIcon);
export const ComputerLinkIcon = shellIcon(Link2Icon);
export const SearchIcon = shellIcon(LucideSearchIcon);
export const BackIcon = shellIcon(ArrowLeftIcon);
export const ForwardIcon = shellIcon(ArrowRightIcon);
export const FilterIcon = shellIcon(ListFilterIcon);
export const CheckIcon = shellIcon(LucideCheckIcon);
export const PinIcon = shellIcon(LucidePinIcon);
export const MoreIcon = shellIcon(EllipsisIcon);

export function ChevronIcon({
  direction,
  size = 16,
  className = "shrink-0",
}: {
  readonly direction: "down" | "right" | "up";
  readonly size?: number;
  readonly className?: string;
}) {
  return <PacMorphIcon name={direction} size={size} className={className} />;
}

const COMPUTER_ICONS: Record<EnvironmentMachineKind, LucideIcon> = {
  cloud: CloudIcon,
  server: ServerIcon,
  linux: ServerIcon,
  "mac-mini": HardDriveIcon,
  "mac-studio": HardDriveIcon,
  desktop: MonitorIcon,
  laptop: MonitorIcon,
};

export function ComputerIcon({
  machine,
  size = 16,
  className = "shrink-0",
  ...props
}: LucideProps & { readonly machine: EnvironmentMachineKind }) {
  const Icon = COMPUTER_ICONS[machine];
  return <Icon aria-hidden size={size} strokeWidth={1.75} className={className} {...props} />;
}
