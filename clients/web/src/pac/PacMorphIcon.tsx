import {
  AppWindow,
  ArrowRightLeft,
  ArrowUp,
  Bot,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CircleAlert,
  CircleArrowUp,
  CircleCheck,
  Cloud,
  CodeXml,
  Copy,
  CornerUpRight,
  Download,
  Ellipsis,
  Eye,
  EyeOff,
  Folder,
  FolderInput,
  Globe,
  Hammer,
  type IconNode,
  Layers,
  LayoutGrid,
  Lightbulb,
  Link,
  List,
  ListPlus,
  ListTodo,
  LoaderCircle,
  Menu,
  Maximize2,
  MessageCircle,
  Minimize2,
  Monitor,
  PanelLeft,
  Pause,
  Play,
  Plus,
  Route,
  Search,
  Smartphone,
  Square,
  SquarePen,
  Terminal,
  Type,
  Wrench,
  X,
  Zap,
} from "lucide";
import { MorphIcon, type MorphIconProps } from "morphicons/react";

import { cn } from "~/lib/utils";

/*! REICON UserLaptop (https://agent.reicon.dev/icon/user-laptop).
 *
 * MIT License
 *
 * Copyright (c) 2025 REICON
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
const workAtDesk: IconNode = [
  ["circle", { cx: 10.667, cy: 6.666, r: 4.334 }],
  ["path", { d: "M2.604 19.333a9.65 9.65 0 0 1 7.341-4.306" }],
  [
    "path",
    {
      d: "M19.9 21h-8.233l2.49-5.6a.67.67 0 0 1 .61-.4h7.208c.482 0 .805.493.609.933L20.509 20.6a.67.67 0 0 1-.609.4M11.667 21h-4",
    },
  ],
];

const ICONS = {
  send: ArrowUp,
  bot: Bot,
  "work-at-desk": workAtDesk,
  folder: Folder,
  layers: Layers,
  brain: Lightbulb,
  browser: AppWindow,
  computer: Monitor,
  code: CodeXml,
  device: Smartphone,
  "list-todo": ListTodo,
  "loader-circle": LoaderCircle,
  "circle-alert": CircleAlert,
  "circle-arrow-up": CircleArrowUp,
  "circle-check": CircleCheck,
  eye: Eye,
  globe: Globe,
  hammer: Hammer,
  search: Search,
  "message-circle": MessageCircle,
  "square-pen": SquarePen,
  more: Ellipsis,
  type: Type,
  terminal: Terminal,
  "remote-computer": Monitor,
  "peer-to-peer": ArrowRightLeft,
  cloud: Cloud,
  route: Route,
  wrench: Wrench,
  x: X,
  zap: Zap,
  download: Download,
  save: FolderInput,
  stop: Square,
  check: Check,
  copy: Copy,
  link: Link,
  reveal: Eye,
  hide: EyeOff,
  grid: LayoutGrid,
  list: List,
  pause: Pause,
  add: Plus,
  menu: Menu,
  close: X,
  queue: ListPlus,
  steer: CornerUpRight,
  resume: Play,
  maximize: Maximize2,
  minimize: Minimize2,
  left: ChevronLeft,
  right: ChevronRight,
  down: ChevronDown,
  up: ChevronUp,
  panel: PanelLeft,
};

export function PacMorphIcon({
  name,
  size = 16,
  spring = "snappy",
  className,
}: Pick<MorphIconProps, "size" | "spring"> & {
  readonly className?: string | undefined;
  readonly name: keyof typeof ICONS;
}) {
  return (
    <MorphIcon
      className={cn("pac-morph-icon", className)}
      aria-hidden="true"
      data-pac-icon={name}
      icon={ICONS[name]}
      reducedMotion="user"
      size={size}
      spring={spring}
      strokeWidth={1.75}
    />
  );
}
