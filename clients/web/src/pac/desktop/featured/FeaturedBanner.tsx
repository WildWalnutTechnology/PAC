import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import type { CatalogApp } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import type { ReactNode } from "react";

import { memoryLabel } from "../appCenter.logic";
import { DesktopGlyph } from "../glyphs";
import conversation from "./conversation.webp";
import workflow from "./workflow.webp";
import documents from "./documents.webp";
import "../appCenterCards.css";
import "./featuredBanner.css";

const covers: Readonly<Record<string, string>> = {
  "catalog.open-webui": conversation,
  "catalog.dify": workflow,
  "catalog.libreoffice": documents,
};

export function FeaturedBanner({
  entry,
  picks,
  button,
  onDetails,
  onPick,
}: {
  entry: CatalogApp;
  picks: readonly CatalogApp[];
  button: ReactNode;
  onDetails: () => void;
  onPick: (id: string) => void;
}) {
  const gt = useGT();
  const formattingLocale = useFormattingLocale();
  const index = picks.findIndex((pick) => pick.id === entry.id);
  return (
    <section
      data-pac-feature="banner"
      data-pac-featured={entry.id}
      aria-label={gt({ context: "app center" })`Featured`}
    >
      <div data-pac-feature="art" aria-hidden="true">
        {picks
          .filter((pick) => covers[pick.id])
          .map((pick) => (
            <img key={pick.id} src={covers[pick.id]} alt="" data-active={pick.id === entry.id} />
          ))}
        {!covers[entry.id] && (
          <DesktopGlyph kind="app" appId={entry.id} icon={entry.icon} size={92} />
        )}
      </div>
      <div data-pac-feature="copy">
        <div data-pac-feature="byline">
          <DesktopGlyph kind="app" appId={entry.id} icon={entry.icon} size={16} />
          {entry.title}
        </div>
        <h3>
          <button type="button" onClick={onDetails}>
            {entry.featured?.headline ?? entry.title}
          </button>
        </h3>
        <p>{entry.featured?.body}</p>
        <div data-pac-feature="actions">
          {button}
          {entry.memoryMb ? (
            <span>{gt`Needs ${{ memory: memoryLabel(entry.memoryMb, formattingLocale) }} of memory`}</span>
          ) : null}
        </div>
      </div>
      {picks.length > 1 && (
        <div data-pac-feature="pager">
          {([-1, 1] as const).map((step) => {
            const next = picks[(index + step + picks.length) % picks.length]!;
            const Icon = step === -1 ? ChevronLeftIcon : ChevronRightIcon;
            return (
              <SharedTooltipTrigger
                key={step}
                label={next.title}
                render={
                  <button
                    type="button"
                    aria-label={step === -1 ? gt`Previous featured app` : gt`Next featured app`}
                    onClick={() => onPick(next.id)}
                  />
                }
              >
                <Icon size={16} />
              </SharedTooltipTrigger>
            );
          })}
          <span aria-live="polite">
            {index + 1} / {picks.length}
          </span>
        </div>
      )}
    </section>
  );
}
