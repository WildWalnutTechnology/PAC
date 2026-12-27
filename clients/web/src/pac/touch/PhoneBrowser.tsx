import { Dialog } from "@base-ui/react/dialog";
import type { PreviewSessionSnapshot, ScopedThreadRef } from "@t3tools/contracts";
import { useGT, useLocale } from "gt-react";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  GlobeIcon,
  PanelsTopLeftIcon,
  PlusIcon,
  RotateCwIcon,
  SearchIcon,
  SquareArrowOutUpRightIcon,
  CopyIcon,
  XIcon,
} from "lucide-react";
import { createContext, useContext, useState, type ComponentProps } from "react";
import type { PreviewChromeRow } from "~/components/preview/PreviewChromeRow";
import { closePreviewSession } from "~/components/preview/closePreviewSession";
import { openPreviewSession } from "~/components/preview/openPreviewSession";
import { toastManager } from "~/components/ui/toast";
import { setActivePreviewTab, useThreadPreviewState } from "~/previewStateStore";
import { previewEnvironment } from "~/state/preview";
import { useAtomCommand } from "~/state/use-atom-command";
import { BrowserVerificationHelp } from "../desktop/BrowserVerification";
import { usePhonePageBack } from "../shell/PhoneNavigation";
import { PhoneDictation } from "./PhoneDictation";
import "./phoneBrowser.css";

interface BrowserHost {
  readonly thread: ScopedThreadRef;
  readonly home: string;
  readonly visible: boolean;
  readonly online: boolean;
  readonly onComputer: ((origin: string) => void) | null;
}

export const PhoneBrowserHost = createContext<BrowserHost | null>(null);

export function PhoneBrowserBar(controls: ComponentProps<typeof PreviewChromeRow>) {
  const host = useContext(PhoneBrowserHost);
  return host ? <BrowserBar host={host} controls={controls} /> : null;
}

function BrowserBar({
  host,
  controls,
}: {
  host: BrowserHost;
  controls: ComponentProps<typeof PreviewChromeRow>;
}) {
  const gt = useGT();
  const locale = useLocale();
  const [tabs, setTabs] = useState(false);
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const { thread, home, online, visible, onComputer } = host;
  const { urlInputRef } = controls;
  const state = useThreadPreviewState(thread);
  const open = useAtomCommand(previewEnvironment.open);
  const close = useAtomCommand(previewEnvironment.close, "preview close");
  const sessions = Object.values(state.sessions);
  const dismiss = () => {
    setTabs(false);
    setQuery("");
  };
  usePhonePageBack(tabs && visible ? dismiss : null);
  const unavailable = !online || !visible;
  const newTab = async () => {
    if (opening || unavailable) return;
    setOpening(true);
    const result = await openPreviewSession({
      openPreview: open,
      threadRef: thread,
      url: home,
    }).finally(() => setOpening(false));
    if (result._tag === "Success") {
      setActivePreviewTab(thread, result.value.tabId);
      dismiss();
    } else toastManager.add({ type: "error", title: gt`Could not open tab` });
  };
  const closeTab = (snapshot: PreviewSessionSnapshot) => {
    if (unavailable || state.closingTabIds.has(snapshot.tabId)) return;
    void closePreviewSession({
      closePreview: close,
      threadRef: thread,
      tabId: snapshot.tabId,
      snapshot,
    });
  };
  const rows = sessions.flatMap((snapshot) => {
    const page = snapshot.navStatus;
    const url = page._tag === "Idle" ? "" : page.url;
    const title = (page._tag !== "Idle" && page.title) || url || gt`New tab`;
    if (
      !(title + " " + url)
        .toLocaleLowerCase(locale)
        .includes(query.trim().toLocaleLowerCase(locale))
    )
      return [];
    return [{ snapshot, title, url }];
  });
  const add = (
    <button
      type="button"
      disabled={unavailable || opening}
      onClick={() => void newTab()}
      aria-label={gt`New tab`}
    >
      <PlusIcon size={22} />
    </button>
  );
  return (
    <div data-phone-browser-bar="">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const value = (draft ?? controls.url).trim();
          if (value && !controls.inputDisabled && online) controls.onSubmit(value);
          urlInputRef.current?.blur();
        }}
      >
        {controls.leadingActions}
        {visible && state.snapshot?.navStatus._tag === "Success" && online && (
          <BrowserVerificationHelp url={controls.url} onComputer={onComputer} phone />
        )}

        {controls.onOpenInBrowser && (
          <button
            type="button"
            onClick={controls.onOpenInBrowser}
            aria-label={gt`Open in system browser`}
          >
            <SquareArrowOutUpRightIcon size={19} />
          </button>
        )}
        <input
          ref={urlInputRef}
          type="text"
          enterKeyHint="go"
          inputMode="url"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          value={draft ?? controls.url}
          disabled={unavailable || controls.inputDisabled}
          placeholder={gt`Search or enter address`}
          aria-label={gt`Address`}
          onFocus={(event) => {
            setDraft(controls.url);
            event.currentTarget.select();
          }}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onBlur={() => setDraft(null)}
        />
        <button
          type="button"
          aria-label={controls.loading ? gt`Stop loading` : gt`Reload`}
          disabled={unavailable || (!controls.loading && controls.refreshDisabled)}
          onClick={controls.loading ? controls.onStopLoading : controls.onRefresh}
        >
          {controls.loading ? <XIcon size={20} /> : <RotateCwIcon size={18} />}
        </button>
      </form>
      <div role="toolbar" aria-label={gt`Navigation`}>
        <button
          type="button"
          disabled={unavailable || !controls.canGoBack}
          aria-label={gt`Back`}
          onClick={controls.onBack}
        >
          <ChevronLeftIcon />
        </button>
        <button
          type="button"
          disabled={unavailable || !controls.canGoForward}
          aria-label={gt`Forward`}
          onClick={controls.onForward}
        >
          <ChevronRightIcon />
        </button>
        {add}
        <button type="button" onClick={() => setTabs(true)} aria-label={gt`Tabs`}>
          <CopyIcon size={21} />
        </button>
        {controls.trailingActions}
      </div>
      <Dialog.Root
        open={tabs && visible}
        onOpenChange={(open) => {
          if (!open) dismiss();
        }}
      >
        <Dialog.Portal>
          <Dialog.Popup data-phone-browser-tabs="">
            <header>
              <Dialog.Close data-pac-phone-circle="" aria-label={gt`Back`}>
                <ChevronLeftIcon size={21} />
              </Dialog.Close>
              <Dialog.Title>
                {gt`Tabs`} · {sessions.length}
              </Dialog.Title>
              <span data-pac-phone-circle="">{add}</span>
            </header>
            <label>
              <SearchIcon size={20} />
              <input
                type="search"
                placeholder={gt`Search tabs`}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label={gt`Search tabs`}
              />
              <PhoneDictation value={query} onText={setQuery} />
            </label>
            <div data-phone-tab-grid="">
              {rows.map(({ snapshot, title, url }) => (
                <article
                  key={snapshot.tabId}
                  data-selected={state.activeTabId === snapshot.tabId || undefined}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setActivePreviewTab(thread, snapshot.tabId);
                      dismiss();
                    }}
                    disabled={state.closingTabIds.has(snapshot.tabId)}
                  >
                    <span>
                      <GlobeIcon size={18} />
                      <strong className="truncate">{title}</strong>
                    </span>
                    <span>
                      <PanelsTopLeftIcon size={32} />
                      <span className="line-clamp-3 break-all">{url || title}</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-label={gt`Close tab` + " · " + title}
                    disabled={unavailable || state.closingTabIds.has(snapshot.tabId)}
                    onClick={() => closeTab(snapshot)}
                  >
                    <XIcon size={18} />
                  </button>
                </article>
              ))}
              {!rows.length && (
                <p className="col-span-full p-8 text-center text-base text-(--pac-touch-quiet)">
                  {query ? gt`No results` : gt`No open tabs`}
                </p>
              )}
            </div>
            <Dialog.Close>{gt`Done`}</Dialog.Close>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
