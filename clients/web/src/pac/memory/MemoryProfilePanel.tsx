import type { MemoryProfile, MemoryScope } from "@t3tools/pac-contracts";
import { T, useGT, useLocale } from "gt-react";
import {
  ChevronDownIcon,
  CircleUserRoundIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";
import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import {
  canWrite,
  profileSummary,
  readableDate,
  type MemoryOperation,
  type ProfileField,
} from "./memoryPalace.logic";

interface Props {
  profile: MemoryProfile | null;
  scope: MemoryScope;
  change: (operation: MemoryOperation) => void;
  collapsed: boolean;
}
interface Detail {
  text: string;
  evidence?: string | null | undefined;
}

export function MemoryProfilePanel({ profile, scope, change, collapsed }: Props) {
  const gt = useGT();
  const locale = useLocale();
  const [open, setOpen] = useState(!collapsed);
  const summary = profileSummary(profile);
  const writable = canWrite(scope);
  const removable = scope.role !== "viewer";
  const details: ReadonlyArray<{
    field: Exclude<ProfileField, "summary">;
    label: string;
    rows: Detail[];
  }> = [
    {
      field: "explicit_info",
      label: gt`Stated facts`,
      rows:
        profile?.explicit_info.map((item) => ({
          text: item.description,
          evidence: item.evidence,
        })) ?? [],
    },
    {
      field: "implicit_traits",
      label: gt`Inferred traits`,
      rows:
        profile?.implicit_traits.map((item) => ({
          text: item.description,
          evidence: item.basis,
        })) ?? [],
    },
    {
      field: "pending",
      label: gt`Pending confirmation`,
      rows: profile?.pending?.map((item) => ({ text: item.description })) ?? [],
    },
    {
      field: "do_not_record",
      label: gt`Excluded topics`,
      rows: profile?.do_not_record.map((item) => ({ text: item.topic })) ?? [],
    },
  ];
  const hasFacts = Boolean(
    summary ||
    profile?.explicit_info.length ||
    profile?.implicit_traits.length ||
    profile?.pending?.length,
  );
  const edit = (field: ProfileField, text = "", index?: number, remove = false) =>
    change({
      action: "profile",
      field,
      text,
      etag: profile?.etag ?? null,
      remove,
      ...(index === undefined ? {} : { index }),
    });
  const actions = (field: ProfileField, text: string, index?: number) => (
    <div className="flex shrink-0 items-center">
      {writable && field !== "pending" && (
        <Button
          variant="ghost"
          size="icon"
          aria-label={field === "summary" ? gt`Edit summary` : gt`Edit profile entry`}
          onClick={() => edit(field, text, index)}
        >
          <PencilIcon />
        </Button>
      )}
      {removable && (
        <Button
          variant="ghost"
          size="icon"
          aria-label={field === "summary" ? gt`Delete summary` : gt`Delete profile entry`}
          onClick={() => edit(field, text, index, true)}
        >
          <Trash2Icon />
        </Button>
      )}
    </div>
  );
  return (
    <section
      aria-label={gt`User profile`}
      className="rounded-pac-card border border-border bg-card px-4 @[640px]/library:px-5"
    >
      <button
        type="button"
        className="flex min-h-14 w-full items-center gap-2 text-left"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <CircleUserRoundIcon aria-hidden className="size-4.5 shrink-0 text-pac-chart-blue" />
        <span className="text-base font-semibold">
          <T>User profile</T>
        </span>
        {profile?.primary_language && (
          <span className="text-xs text-muted-foreground">{profile.primary_language}</span>
        )}
        {profile?.timestamp ? (
          <span className="ml-auto text-xs text-muted-foreground">
            {readableDate(profile.timestamp, locale)}
          </span>
        ) : null}
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "size-4 text-muted-foreground",
            !profile?.timestamp && "ml-auto",
            open && "rotate-180",
          )}
        />
      </button>
      {open && (
        <div className="pb-3">
          {summary ? (
            <div className="mb-2 flex items-start justify-between gap-3">
              <p className="py-1 text-sm leading-6 whitespace-pre-wrap wrap-anywhere">{summary}</p>
              {actions("summary", summary)}
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2">
              {!hasFacts && (
                <p className="max-w-prose text-pac-sm leading-5 text-muted-foreground">
                  {scope.kind === "user"
                    ? gt`Add preferences you want to use across private projects on this computer.`
                    : scope.kind === "bot"
                      ? gt`Find something you discussed in private or add a memory yourself.`
                      : gt`EverOS learns from eligible conversations here. You can also add a fact yourself.`}
                </p>
              )}
              {writable && (
                <Button variant="ghost" size="sm" onClick={() => edit("summary")}>
                  <PlusIcon />
                  <T>Add summary</T>
                </Button>
              )}
            </div>
          )}
          <div className="divide-y divide-border border-t border-border">
            {details
              .filter(({ field, rows }) => field !== "pending" || rows.length > 0)
              .map(({ field, label, rows }) => (
                <section key={field} className="py-1" aria-label={label}>
                  <div className="flex min-h-10 items-center gap-2">
                    <h3 className="text-pac-sm font-medium">{label}</h3>
                    <span className="tabular-nums text-xs text-muted-foreground">
                      {rows.length}
                    </span>
                    {writable && (field === "explicit_info" || field === "do_not_record") && (
                      <div className="ml-auto">
                        <Button variant="ghost" size="sm" onClick={() => edit(field)}>
                          <PlusIcon />
                          {field === "do_not_record" ? gt`Exclude topic` : gt`Add fact`}
                        </Button>
                      </div>
                    )}
                  </div>
                  {field === "pending" && scope.kind !== "bot" && (
                    <p className="pb-2 text-pac-sm leading-5 text-muted-foreground">
                      <T>EverOS waits for more evidence before adding these to your profile.</T>
                    </p>
                  )}
                  {rows.map(({ text, evidence }, index) => (
                    <div
                      key={JSON.stringify([profile?.etag, field, index])}
                      className="flex items-start justify-between gap-2 pb-2"
                    >
                      <div className="min-w-0 space-y-1 pt-1 text-sm leading-5.5 wrap-anywhere">
                        <p className="whitespace-pre-wrap">{text}</p>
                        {evidence && evidence !== text && (
                          <details>
                            <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">
                              <T>Evidence</T>
                            </summary>
                            <blockquote className="my-2 border-l-2 border-border pl-3 text-pac-sm text-muted-foreground whitespace-pre-wrap">
                              {evidence}
                            </blockquote>
                          </details>
                        )}
                        {writable && field === "pending" && (
                          <Button variant="link" size="xs" onClick={() => edit(field, text, index)}>
                            <T>Confirm as fact</T>
                          </Button>
                        )}
                        {writable && field === "explicit_info" && scope.kind === "project" && (
                          <Button
                            variant="link"
                            size="xs"
                            onClick={() => change({ action: "personal", text })}
                          >
                            <T>Use across private projects</T>
                          </Button>
                        )}
                      </div>
                      {actions(field, text, index)}
                    </div>
                  ))}
                </section>
              ))}
          </div>
          {hasFacts && removable && profile && (
            <div className="flex justify-end border-t border-border pt-2">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => change({ action: "reset", etag: profile.etag })}
              >
                <T>Reset profile</T>
              </Button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
