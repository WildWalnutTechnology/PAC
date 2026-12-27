import { useGT } from "gt-react";
import { TriangleAlertIcon, XIcon } from "lucide-react";
import { useRef, type ReactNode } from "react";
import {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Input } from "~/components/ui/input";
import { Spinner } from "~/components/ui/spinner";
import { formatBytes } from "~/lib/formatBytes";
import { usePacCompact } from "../shell/pacPhone";
import { careGroups, defaultSelection, totalBytes, type CareItem } from "./care.logic";

interface ConfirmationProps {
  readonly busy: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}

/** Replaces the picker, never layered above it. Enter defaults to cancel. */
export function CleanupConfirmation(
  props: ConfirmationProps & {
    readonly title: string;
    readonly description: ReactNode;
    readonly action: string;
  },
) {
  const gt = useGT();
  const cancel = useRef<HTMLButtonElement>(null);
  const phone = usePacCompact();
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !props.busy) props.onCancel();
      }}
    >
      <AlertDialogPopup
        initialFocus={cancel}
        className="max-w-[400px]"
        data-phone-cleanup-confirm={phone ? "" : undefined}
      >
        <AlertDialogHeader className="text-left">
          {phone && (
            <button
              type="button"
              aria-label={gt`Close`}
              disabled={props.busy}
              onClick={props.onCancel}
            >
              <XIcon size={20} aria-hidden />
            </button>
          )}
          <AlertDialogTitle>{props.title}</AlertDialogTitle>
          <AlertDialogDescription>
            {phone && <TriangleAlertIcon aria-hidden size={23} className="mb-3 text-pac-warn" />}
            {props.description}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter variant="bare">
          <Button ref={cancel} variant="outline" disabled={props.busy} onClick={props.onCancel}>
            {gt`Cancel`}
          </Button>
          <Button
            variant="destructive-outline"
            data-pac-cleanup-action=""
            disabled={props.busy}
            onClick={(event) => {
              if (event.detail < 2) props.onConfirm();
            }}
          >
            {props.busy ? <Spinner size="sm" /> : null}
            {props.action}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

/** A bordered list; rows separate with a hairline. */
export function CleanupList(props: { readonly children: ReactNode }) {
  return (
    <div className="flex flex-col divide-y divide-foreground/8 rounded-xl border border-foreground/10">
      {props.children}
    </div>
  );
}

export function CleanupItems(props: {
  readonly items: readonly CareItem[];
  readonly chosen: ReadonlySet<string>;
  readonly disabled: boolean;
  readonly onChange: (ids: ReadonlySet<string>) => void;
}) {
  const gt = useGT();
  const groupLabel: Record<CareItem["group"], string> = {
    pac: gt`Pac data`,
    docker: gt`Container images`,
    cache: gt`Caches`,
    build: gt`Build output`,
    logs: gt`Logs`,
  };
  const toggle = (ids: string[], checked: boolean) => {
    const next = new Set(props.chosen);
    for (const id of ids) {
      if (checked) next.add(id);
      else next.delete(id);
    }
    props.onChange(next);
  };
  return careGroups(props.items).map((group) => {
    const ids = group.items.map((item) => item.id);
    const on = ids.filter((id) => props.chosen.has(id)).length;
    const canToggleGroup = ids.length > 1 && defaultSelection(group.items).size === ids.length;
    return (
      <section key={group.group} className="flex flex-col gap-2">
        <div className="flex items-center gap-2.5 px-3 text-xs text-muted-foreground">
          {canToggleGroup ? (
            <Checkbox
              aria-label={groupLabel[group.group]}
              checked={on === ids.length}
              indeterminate={on > 0 && on < ids.length}
              disabled={props.disabled}
              onCheckedChange={(checked) => toggle(ids, checked)}
            />
          ) : null}
          <h3 className="min-w-0 flex-1 font-medium">{groupLabel[group.group]}</h3>
          <span className="shrink-0 tabular-nums">{formatBytes(group.bytes)}</span>
        </div>
        <CleanupList>
          {group.items.map((item) => (
            <label
              key={item.id}
              className="flex min-h-11 cursor-pointer items-center gap-2.5 px-3 py-2 text-pac-sm hover:bg-foreground/4"
            >
              <Checkbox
                checked={props.chosen.has(item.id)}
                disabled={props.disabled}
                onCheckedChange={(checked) => toggle([item.id], checked)}
              />
              <span className="min-w-0 flex-1 wrap-anywhere">
                <span className="block font-medium">{item.label}</span>
                {item.path || item.optIn ? (
                  <span className="block text-xs text-muted-foreground">
                    {item.optIn ? gt`You may need to download or rebuild these images.` : item.path}
                  </span>
                ) : null}
              </span>
              <span className="shrink-0 text-right tabular-nums">{formatBytes(item.bytes)}</span>
            </label>
          ))}
        </CleanupList>
      </section>
    );
  });
}

export function DeleteSelection(
  props: ConfirmationProps & {
    readonly items: readonly CareItem[];
    readonly computer?: string;
  },
) {
  const gt = useGT();
  return (
    <CleanupConfirmation
      {...props}
      title={gt`Clean ${{ size: formatBytes(totalBytes(props.items)) }}`}
      action={props.busy ? gt`Cleaning up…` : gt`Delete permanently`}
      description={
        <>
          {props.computer ? (
            <span className="mb-2 block font-medium text-foreground">{props.computer}</span>
          ) : null}
          {gt`Permanently delete the selected items? This cannot be undone.`}
          <span className="mt-3 block divide-y divide-foreground/10">
            {props.items.map((item) => (
              <span key={item.id} className="flex items-baseline gap-3 py-2">
                <span className="min-w-0 flex-1">
                  <span className="block font-medium text-foreground">{item.label}</span>
                  {item.optIn || item.path ? (
                    <span className="block text-xs">
                      {item.optIn
                        ? gt`You may need to download or rebuild these images.`
                        : item.path}
                    </span>
                  ) : null}
                </span>
                <span className="shrink-0 text-pac-sm tabular-nums">{formatBytes(item.bytes)}</span>
              </span>
            ))}
          </span>
        </>
      }
    />
  );
}

export function CleanupSearch(props: {
  readonly value: string;
  readonly onChange: (value: string) => void;
}) {
  const gt = useGT();
  return (
    <Input
      type="search"
      aria-label={gt`Search`}
      placeholder={gt`Search`}
      value={props.value}
      onValueChange={props.onChange}
    />
  );
}
