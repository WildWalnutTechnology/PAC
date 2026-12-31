import { ChevronDown, FileText, FolderOpen, RefreshCw, Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { AttachedFileChip } from "@/components/AttachmentPreview";
import { FileArtPalette } from "@/components/bot-panel/FileFormatArt";
import { LibraryThumbnail } from "@/components/bot-panel/LibraryThumbnail";
import {
  allLibraryItems,
  knownThreads,
  libraryItems,
  threadLabel,
} from "@/components/bot-panel/library-items";
import { useColorScheme } from "@/lib/color-scheme";
import { t } from "@/lib/i18n";
import { api } from "@/state/api";
import { visibleMessages, type Bot } from "@/state/store";
import { AttachmentGallery, splitMessageAttachments } from "@/components/AttachmentGallery";
import { attachmentBasename } from "@/lib/composer-attachments";

type Library = NonNullable<Parameters<typeof allLibraryItems>[2]>;
const pageSize = 20;

/** A recorded path is useful context, but never authorizes a preview or download. */
export function PacBotFiles({ bot }: { bot: Bot }) {
  return <FileList key={bot.id} bot={bot} />;
}

function FileList({ bot }: { bot: Bot }) {
  // Refresh the library when conversations change without remounting the Bot's search box.
  const [revision, retry] = useState(0);
  const requestKey = JSON.stringify([bot.threadId, [...knownThreads(bot)].sort(), revision]);
  const [response, setResponse] = useState<{ key: string; data: Library | null }>();
  const loading = response?.key !== requestKey;
  const remote = response?.data;
  const [filter, setFilter] = useState("");
  const [expanded, expand] = useState(false);
  const dark = useColorScheme() === "dark";
  useEffect(() => {
    const request = new AbortController();
    void api<Library>(`/api/bots/${encodeURIComponent(bot.id)}/library`, { signal: request.signal })
      .then((result) => {
        if (request.signal.aborted) return;
        const data =
          Array.isArray(result?.files) && Array.isArray(result.pages) && Array.isArray(result.apps)
            ? result
            : null;
        setResponse({ key: requestKey, data });
      })
      .catch(() => {
        if (!request.signal.aborted) setResponse({ key: requestKey, data: null });
      });
    return () => request.abort();
  }, [bot.id, requestKey]);

  const { shared, unshared } = useMemo(
    () => allLibraryItems(bot, libraryItems(bot), remote ?? null),
    [bot, remote],
  );
  // The library separates pictures from files. Retain the original message for image access.
  const pictures = useMemo(() => {
    const known = knownThreads(bot);
    const loaded = new Set(bot.messages.map((message) => message.id));
    const replies = [
      ...visibleMessages(bot)
        .filter((message) => message.role === "bot" && message.kind === "text")
        .map((message) => ({
          threadId: bot.threadId,
          messageId: message.id,
          at: message.at,
          attachments: message.attachments,
        })),
      ...(remote?.files ?? []).filter(
        (reply) =>
          known.has(reply.threadId) &&
          !(reply.threadId === bot.threadId && loaded.has(reply.messageId)),
      ),
    ];
    const seen = new Set<string>();
    return replies
      .sort((a, b) => b.at - a.at)
      .flatMap(({ threadId, messageId, attachments }) =>
        splitMessageAttachments(attachments).images.flatMap((path) => {
          if (seen.has(path)) return [];
          seen.add(path);
          return [{ path, name: attachmentBasename(path), threadId, messageId }];
        }),
      );
  }, [bot, remote]);
  const needle = filter.trim().toLowerCase();
  const files = shared.filter(({ file }) => file.private || file.linked);
  const paths = [
    ...new Set([
      ...shared.filter(({ file }) => !file.private && !file.linked).map(({ file }) => file.path),
      ...unshared.filter((path) => !pictures.some((picture) => picture.path === path)),
    ]),
  ];
  const results = files.filter(({ file }) => file.name.toLowerCase().includes(needle));
  const matchingPaths = paths.filter((path) => path.toLowerCase().includes(needle));
  const matches = pictures.filter(({ name }) => name.toLowerCase().includes(needle));
  const total = files.length + paths.length + pictures.length;
  const count = results.length + matches.length + matchingPaths.length;
  const images = expanded ? matches : matches.slice(0, Math.max(0, pageSize - results.length));
  const visiblePaths = expanded
    ? matchingPaths
    : matchingPaths.slice(0, Math.max(0, pageSize - results.length - images.length));
  const shown = expanded ? results : results.slice(0, pageSize);
  return (
    <div data-panel-tabpanel="library" aria-busy={loading}>
      <header className="flex items-center gap-2 py-3 text-sm font-medium">
        <FolderOpen size={17} aria-hidden />
        {t("botPanel.library.files")}
        <span className="pac-file-count">{total}</span>
        <button
          type="button"
          aria-label={t("activity.refresh")}
          disabled={loading}
          className="ms-auto grid size-8 place-items-center rounded-full bg-control"
          onClick={() => retry((n) => n + 1)}
        >
          <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
        </button>
      </header>
      {remote === null && !loading && (
        <div role="alert" className="flex items-center justify-between gap-2 py-3 text-[13px]">
          {t("files.failed")}
          <button type="button" className="ui-button" onClick={() => retry(revision + 1)}>
            {t("chat.retry")}
          </button>
        </div>
      )}
      {total > 0 ? (
        <section data-panel-card="files">
          <label className="pac-file-search">
            <Search size={15} aria-hidden="true" />
            <input
              type="search"
              aria-label={t("toolStep.searchFiles")}
              placeholder={t("toolStep.searchFiles")}
              value={filter}
              onKeyDown={(event) => {
                if (event.key !== "Escape" || event.nativeEvent.isComposing || !filter) return;
                event.preventDefault();
                event.stopPropagation();
                setFilter("");
                expand(false);
              }}
              onChange={(event) => {
                setFilter(event.currentTarget.value);
                expand(false);
              }}
            />
            {needle && <span className="pac-file-count">{count}</span>}
          </label>
          {count === 0 && (
            <p role="status" className="py-6 text-center text-[13px] text-ink-secondary">
              {t("rail.noMatch")}
            </p>
          )}
          <FileArtPalette dark={dark} count={shown.length}>
            <ul className="flex flex-col">
              {shown.map(({ file, threadId, messageId }) => (
                <li key={JSON.stringify([threadId, messageId, file.path])} className="min-w-0">
                  <AttachedFileChip
                    file={file}
                    message={{ threadId, messageId }}
                    linked={file.linked}
                    note={threadLabel(bot, threadId, false)}
                    className="w-full max-w-none"
                    icon={<LibraryThumbnail file={file} message={{ threadId, messageId }} />}
                  />
                </li>
              ))}
            </ul>
          </FileArtPalette>
          {images.length > 0 && (
            <ul className="grid grid-cols-2 gap-2 py-2">
              {images.map(({ path, name, threadId, messageId }) => (
                <li key={path} className="min-w-0">
                  <AttachmentGallery images={[path]} message={{ threadId, messageId }} />
                  <span className="block truncate text-xs text-ink-secondary" title={name}>
                    {name}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {visiblePaths.length > 0 && (
            <section className="mt-3 rounded-xl bg-control p-3">
              <h3 className="text-[13px] font-medium">{t("computer.files.notShared")}</h3>
              <p className="mt-1 text-xs text-ink-secondary">{t("computer.files.notSharedHint")}</p>
              <ul className="mt-2 divide-y divide-hairline/50">
                {visiblePaths.map((path) => (
                  <li key={path} className="flex items-center gap-2 py-2">
                    <FileText size={16} className="shrink-0 text-ink-secondary" aria-hidden />
                    <span className="min-w-0">
                      <bdi className="block break-all text-[13px]">{path.split(/[\\/]/).pop()}</bdi>
                      {/[\\/]/.test(path) && (
                        <bdi className="block break-all text-xs text-ink-secondary">{path}</bdi>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {shown.length + images.length + visiblePaths.length < count && (
            <button
              type="button"
              data-library-more="files"
              onClick={() => expand(true)}
              className="flex items-center gap-1.5 px-3 py-2 text-[13px] text-ink-secondary hover:text-ink"
            >
              <ChevronDown size={14} aria-hidden="true" />
              {t("botPanel.library.showAll")}
            </button>
          )}
        </section>
      ) : (
        (loading || remote !== null) && (
          <p
            role="status"
            className="rounded-2xl border border-dashed border-hairline bg-control px-5 py-7 text-center text-[13px] text-ink-secondary"
          >
            {loading ? t("activity.panel.loading") : t("computer.files.empty", { name: bot.name })}
          </p>
        )
      )}
    </div>
  );
}
