import { LayoutGridIcon, MonitorIcon } from "lucide-react";
import { T, useGT } from "gt-react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import type { DesktopEntry } from "./desktop.logic";
import { DesktopGlyph } from "./glyphs";

export type DesktopInfoSubject =
  | {
      readonly kind: "desktop";
      readonly computerLabel: string | null;
      readonly widgetCount: number;
      readonly shortcutCount: number;
    }
  | {
      readonly kind: "entries";
      readonly computerLabel: string | null;
      readonly entries: ReadonlyArray<DesktopEntry>;
      readonly titles: ReadonlyArray<string>;
    };

export function DesktopGetInfoDialog(props: {
  readonly subject: DesktopInfoSubject;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { subject } = props;

  if (subject.kind === "desktop") {
    return (
      <Dialog open onOpenChange={(open) => !open && props.onClose()}>
        <DialogPopup className="sm:max-w-[24rem]">
          <DialogHeader>
            <div className="flex items-center gap-3">
              <MonitorIcon size={40} />
              <div className="min-w-0">
                <DialogTitle>{gt({ context: "the Desktop folder" })`Desktop`}</DialogTitle>
                <DialogDescription>{subject.computerLabel}</DialogDescription>
              </div>
            </div>
          </DialogHeader>
          <DialogPanel>
            <dl className="flex flex-col gap-2.5 text-xs">
              <InfoRow label={gt`App shortcuts`}>{String(subject.shortcutCount)}</InfoRow>
              <InfoRow label={gt`Widgets`}>{String(subject.widgetCount)}</InfoRow>
            </dl>
          </DialogPanel>
          <DialogFooter>
            <Button onClick={props.onClose}>
              <T>Done</T>
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    );
  }

  const single = subject.entries.length === 1 ? subject.entries[0] : undefined;
  const singleTitle = subject.titles[0] ?? "";
  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
      <DialogPopup className="sm:max-w-[24rem]">
        <DialogHeader>
          <div className="flex items-center gap-3">
            {single ? (
              <DesktopGlyph
                kind={single.kind}
                appId={single.id}
                icon={single.icon}
                artworkSize={40}
              />
            ) : (
              <LayoutGridIcon size={40} />
            )}
            <div className="min-w-0">
              <DialogTitle>
                <span className="block truncate">
                  {single ? singleTitle : gt`${{ count: subject.entries.length }} items`}
                </span>
              </DialogTitle>
              <DialogDescription>
                {single ? gt`Application shortcut` : gt`Multiple items`}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>
        <DialogPanel>
          <dl className="flex flex-col gap-2.5 text-xs">
            <InfoRow label={gt`Kind`}>
              {single ? gt`Application shortcut` : gt`Multiple items`}
            </InfoRow>
            {single && <InfoRow label={gt`Application ID`}>{single.id}</InfoRow>}
            {subject.computerLabel && (
              <InfoRow label={gt`Computer`}>{subject.computerLabel}</InfoRow>
            )}
          </dl>
        </DialogPanel>
        <DialogFooter>
          <Button onClick={props.onClose}>
            <T>Done</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function InfoRow(props: { readonly label: string; readonly children: string }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <dt className="shrink-0 text-muted-foreground">{props.label}</dt>
      <dd className="min-w-0 text-right font-medium text-foreground [overflow-wrap:anywhere]">
        {props.children}
      </dd>
    </div>
  );
}
