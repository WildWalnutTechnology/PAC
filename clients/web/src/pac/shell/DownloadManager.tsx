
import { useGT } from "gt-react";
import { DownloadIcon, XIcon } from "lucide-react";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { getFormattingLocale } from "~/i18n/runtime";
import { formatBytes } from "~/lib/formatBytes";
import { useDownloads } from "../files/downloads";

function remainingTime(seconds: number) {
  const format = new Intl.RelativeTimeFormat(getFormattingLocale(), { style: "short" });
  if (seconds < 60) return format.format(Math.ceil(seconds), "second");
  if (seconds < 3600) return format.format(Math.ceil(seconds / 60), "minute");
  return format.format(Math.ceil(seconds / 3600), "hour");
}

export function DownloadManager() {
  const gt = useGT();
  const items = useDownloads();
  if (items.length === 0) return null;
  const title = gt`Download manager`;
  const labels = {
    choosing: gt`Choose a save location`,
    receiving: gt`Downloading…`,
    saving: gt`Saving…`,
  };
  return (
    <Tooltip>
      <Popover>
        <PopoverTrigger
          render={
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={title}
                  className="relative grid size-10 shrink-0 place-items-center rounded-lg text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-pac-focus data-popup-open:bg-sidebar-row-active"
                />
              }
            />
          }
        >
          <DownloadIcon size={19} />
          <span className="absolute top-0 right-0 min-w-4 rounded-full bg-primary px-1 text-3xs leading-4 text-primary-foreground">
            {items.length}
          </span>
        </PopoverTrigger>
        <PopoverPopup
          aria-label={title}
          side="right"
          align="end"
          sideOffset={8}
          width="md"
          padding="none"
        >
          <h2 className="px-4 py-3 text-sm font-medium">{title}</h2>
          <ul className="max-h-[min(50vh,24rem)] overflow-y-auto">
            {items.map((item) => {
              const percent = item.total
                ? Math.min(100, Math.floor((item.loaded * 100) / item.total))
                : null;
              return (
                <li
                  key={item.id}
                  className="flex items-center gap-2 border-t border-border px-4 py-3"
                >
                  <div className="min-w-0 flex-1">
                    <Tooltip>
                      <TooltipTrigger render={<p className="truncate text-sm" />}>
                        {item.name}
                      </TooltipTrigger>
                      <TooltipPopup>{item.name}</TooltipPopup>
                    </Tooltip>
                    <div className="mt-1 flex flex-wrap justify-between gap-1 text-xs text-muted-foreground tabular-nums">
                      <span>

                        {labels[item.state]}
                      </span>
                      {item.state === "receiving" && (
                        <span>
                          {formatBytes(item.loaded)}
                          {item.total ? ` / ${formatBytes(item.total)} · ${percent}%` : ""}
                        </span>
                      )}
                    </div>
                    {item.state === "receiving" && item.bytesPerSecond !== undefined && (
                      <div className="mt-1 flex flex-wrap justify-between gap-1 text-xs text-muted-foreground tabular-nums">
                        <span>{formatBytes(item.bytesPerSecond)}/s</span>
                        {item.total !== null &&
                          item.loaded < item.total &&
                          item.bytesPerSecond > 0 && (
                            <span>
                              ≈ {remainingTime((item.total - item.loaded) / item.bytesPerSecond)}
                            </span>
                          )}
                      </div>
                    )}
                    {item.state === "receiving" && percent !== null && (
                      <div
                        role="progressbar"
                        aria-label={item.name}
                        aria-valuenow={percent}
                        className="mt-2 h-1 overflow-hidden rounded-full bg-muted"
                      >
                        <div
                          className="h-full rounded-full bg-primary"
                          style={{ width: `${percent}%` }}
                        />
                      </div>
                    )}
                  </div>
                  {item.cancel && (
                    <button
                      type="button"
                      aria-label={gt`Cancel`}
                      onClick={item.cancel}
                      className="grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                    >
                      <XIcon size={14} />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </PopoverPopup>
      </Popover>
      <TooltipPopup side="right" variant="rail">
        {title}
      </TooltipPopup>
    </Tooltip>
  );
}
