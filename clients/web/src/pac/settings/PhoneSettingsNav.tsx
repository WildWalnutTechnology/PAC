import { Dialog } from "@base-ui/react/dialog";
import type { ServerProvider } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import {
  BellIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleArrowUpIcon,
  CloudIcon,
  EllipsisIcon,
  HandIcon,
  ImagePlayIcon,
  QrCodeIcon,
  InfoIcon,
  ListChecksIcon,
  LockKeyholeIcon,
  OrbitIcon,
  SmartphoneIcon,
  SunIcon,
  UserIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { QRCodeSvg } from "~/components/ui/qr-code";
import { PAC_DOWNLOAD_URL } from "../website";
import { AccountAvatar } from "../account/AccountAvatar";
import { updateDesktop } from "../desktop/desktopStore";
import { DesktopGlyph } from "../desktop/glyphs";
import { pacPagePath } from "../pages.logic";
import { usePacAccount } from "../shell/accountBridge";
import { usePhonePageBack } from "../shell/PhoneNavigation";
import { PhoneDictation } from "../touch/PhoneDictation";
import { TouchIcon } from "../touch/TouchIcon";
import { useTouchNavigation } from "../touch/navigation";
import type { PacComputer } from "../workspace/computers.logic";
import {
  pacSettingsSection,
  type PacSettingsLocation,
  type PacSettingsSectionId,
} from "./nav.logic";
import { SettingsNavSearch } from "./SettingsNav";
import { PhoneSignOut, SettingsGroup, SettingsLink, SettingsTile } from "./PhoneSettingsRows";
import "./phoneSettings.css";

interface PhoneNavProps {
  readonly location: PacSettingsLocation;
  readonly companion?: boolean;
  readonly overview?: boolean;
  readonly list: "root" | "more" | null;
  readonly computer: PacComputer | null;
  readonly updateCount: number;
  readonly providers: readonly ServerProvider[] | undefined;
  readonly onOpen: (path: string, hash?: string) => void;
}

function usePhoneSettingsTitles() {
  const gt = useGT();
  const m = useMessages();
  const title = (id: PacSettingsSectionId) => {
    switch (id) {
      case "hardware":
        return gt`Hardware`;
      case "my-pac":
        return gt`My cloud computer`;
      default:
        return m(pacSettingsSection(id).label);
    }
  };
  const detailTitle = ({ section, rest }: PacSettingsLocation) => {
    if (section === "hardware" && rest.startsWith("device/")) return gt`Device control`;
    if (section === "appearance" && rest === "desktop") return gt`Desktop wallpaper`;
    if (section === "appearance" && rest === "themes") return gt`Theme store`;
    if (section === "about" && rest === "versions") return gt`Versions`;
    if (section === "about" && rest === "labs") return gt`Experimental features (Labs)`;
    return title(section);
  };
  return { title, detailTitle };
}

export function PhoneSettingsNav(props: PhoneNavProps) {
  const gt = useGT();
  const nav = useTouchNavigation();
  const navigate = useNavigate();
  const { title, detailTitle } = usePhoneSettingsTitles();
  const { list, computer, updateCount, location } = props;
  const { section, rest } = location;
  const [qrOpen, setQrOpen] = useState(false);
  const [fromMore, setFromMore] = useState(false);
  const [query, setQuery] = useState("");
  const account = usePacAccount();
  const nested =
    (section === "account" && !!rest) ||
    (section === "appearance" && (rest === "desktop" || rest === "themes")) ||
    (section === "my-pac" && rest === "manage") ||
    (section === "hardware" && rest.startsWith("device/")) ||
    (section === "network" && rest === "interfaces") ||
    (section === "about" && !!rest) ||
    (section === "agents" && (rest === "add" || rest.startsWith("manage/")));
  const open = (path: string, hash?: string) => {
    setFromMore(list === "more");
    props.onOpen(path, hash);
  };
  const back = () => {
    if (qrOpen) {
      setQrOpen(false);
      return;
    }
    if (query.length) {
      setQuery("");
      return;
    }
    if (list === "root") {
      nav.home();
      return;
    }
    const target = list === "more" ? "" : nested ? section : fromMore ? "more" : "";
    void navigate({ to: pacPagePath("settings", target), search: {}, replace: true });
  };
  usePhonePageBack(props.overview || (props.companion && !qrOpen && !query) ? null : back);
  const item = (id: PacSettingsSectionId, icon: ReactNode, value?: ReactNode) => (
    <SettingsLink
      section={id}
      current={props.companion && !props.overview && section === id}
      label={title(id)}
      icon={icon}
      value={value}
      onClick={() => open(id)}
    />
  );
  const updates = updateCount > 0 && <span className="text-pac-running-blue">{updateCount}</span>;
  const installed = () => {
    if (!computer) return;
    updateDesktop(computer.environmentId, (current) => ({
      ...current,
      appCenterSection: "installed",
      appCenterSelectedId: null,
    }));
    void navigate({ to: pacPagePath("create") });
  };
  const more = gt`More settings`;
  const settings = gt`Settings`;
  return (
    <aside
      aria-label={settings}
      data-pac-settings-nav=""
      data-pac-phone-list={list ?? undefined}
      onKeyDown={(event) => {
        if (!props.overview && event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault();
          back();
        }
      }}
      className="flex min-w-0 shrink-0 flex-col"
    >
      {list === "root" ? (
        <div data-phone-settings-root="">
          <header>
            <h1>{settings}</h1>
            <button
              type="button"
              className="sr-only focus:not-sr-only"
              onClick={nav.home}
            >{gt`Home`}</button>
            <Dialog.Root open={qrOpen} onOpenChange={setQrOpen}>
              <Dialog.Trigger data-pac-phone-circle="" aria-label={gt`Download PAC App`}>
                <QrCodeIcon size={21} strokeWidth={1.7} />
              </Dialog.Trigger>
              <Dialog.Portal>
                <Dialog.Backdrop forceRender data-phone-download-dim="" />
                <Dialog.Popup data-phone-download="">
                  <Dialog.Title className="text-xl font-semibold">{gt`Download PAC App`}</Dialog.Title>
                  <Dialog.Description className="text-base text-(--pac-touch-quiet)">{gt`Scan to open the download page.`}</Dialog.Description>
                  <a
                    href={PAC_DOWNLOAD_URL}
                    rel="noopener noreferrer"
                    target="_blank"
                    aria-label={gt`Open the download page`}
                  >
                    <QRCodeSvg
                      value={PAC_DOWNLOAD_URL}
                      size={216}
                      marginSize={4}
                      title={gt`Open the download page`}
                    />
                  </a>
                  <Dialog.Close className="w-full rounded-full bg-(--pac-touch-blue) py-3 text-base font-semibold text-white">{gt`Done`}</Dialog.Close>
                </Dialog.Popup>
              </Dialog.Portal>
            </Dialog.Root>
          </header>
          <SettingsNavSearch
            query={query}
            providers={props.providers}
            onQueryChange={setQuery}
            onOpenSubpath={(path, hash) => {
              // Keep the detail page mounted after the search target clears its own hash.
              open(
                path === "my-pac" && hash && hash !== "switch-computer" ? "my-pac/manage" : path,
                hash,
              );
            }}
            trailing={!query && <PhoneDictation onText={setQuery} />}
          />
          {!query.trim() && (
            <>
              <button
                type="button"
                data-phone-settings-profile=""
                data-settings-section="account"
                aria-current={props.companion && section === "account" ? "page" : undefined}
                onClick={() => open("account")}
              >
                <AccountAvatar
                  account={account}
                  className="size-[63px] border-0  font-medium text-white"
                />
                <span className="grid min-w-0 flex-1 gap-1.5 text-start">
                  <strong className="line-clamp-3 wrap-anywhere">
                    {account?.name ?? account?.email ?? title("account")}
                  </strong>
                  <span className="line-clamp-2 text-muted-foreground">{gt`PAC account, subscription & sync`}</span>
                </span>
                <ChevronRightIcon
                  size={15}
                  aria-hidden
                  strokeWidth={1.7}
                  className="shrink-0 text-muted-foreground/70"
                />
              </button>
              <SettingsGroup>
                {item("my-pac", <SettingsTile icon={CloudIcon} tone="cloud" />, computer?.label)}
                {item(
                  "device",
                  <SettingsTile icon={SmartphoneIcon} tone="teal" />,
                  window.__pacFormFactor === "phone"
                    ? "iPhone"
                    : window.__pacFormFactor === "tablet"
                      ? "iPad"
                      : undefined,
                )}
              </SettingsGroup>
              <SettingsGroup>
                {item("general", <DesktopGlyph appId="pac.settings" kind="app" size={30} />)}
                {item("appearance", <SettingsTile icon={SunIcon} tone="blue" />)}
                {item("workspace", <TouchIcon name="chats" size={30} />)}
                {item("notifications", <SettingsTile icon={BellIcon} tone="red" />)}
                {item("privacy", <SettingsTile icon={HandIcon} tone="blue" />)}
              </SettingsGroup>
              <SettingsGroup>
                {item("agents", <SettingsTile icon={OrbitIcon} tone="agent" />)}
                {item("media-generation", <SettingsTile icon={ImagePlayIcon} tone="violet" />)}
                <SettingsLink
                  icon={<SettingsTile icon={EllipsisIcon} tone="gray" />}
                  value={updates}
                  label={more}
                  onClick={() => open("more")}
                />
              </SettingsGroup>
            </>
          )}
        </div>
      ) : (
        <>
          <header data-phone-settings-bar="">
            {props.overview ? (
              <span aria-hidden />
            ) : (
              <button type="button" data-pac-phone-circle="" onClick={back} aria-label={gt`Back`}>
                <ChevronLeftIcon aria-hidden size={21} strokeWidth={2.4} />
              </button>
            )}
            <h1>{list === "more" ? more : detailTitle(location)}</h1>
          </header>
          {list === "more" && (
            <div data-phone-settings-more="">
              <SettingsGroup title={computer?.label ?? gt`Cloud computer`}>
                {item("hardware", <DesktopGlyph appId="pac.system" kind="system" size={30} />)}
                {item("network", <DesktopGlyph appId="pac.network" kind="network" size={30} />)}
                {item("code", <DesktopGlyph appId="pac.terminal" kind="terminal" size={30} />)}
                {item("scheduled-tasks", <SettingsTile icon={ListChecksIcon} tone="orange" />)}
                {item("secrets", <SettingsTile icon={LockKeyholeIcon} tone="cloud" />)}
              </SettingsGroup>
              <SettingsGroup title={gt`Management`}>
                {computer && (
                  <SettingsLink
                    icon={<DesktopGlyph appId="pac.app-center" kind="app-center" size={30} />}
                    label={gt`Installed apps`}
                    onClick={installed}
                  />
                )}
                {item("updates", <SettingsTile icon={CircleArrowUpIcon} tone="blue" />, updates)}
                {item("about", <SettingsTile icon={InfoIcon} tone="gray" />)}
              </SettingsGroup>
              <SettingsGroup title={gt`Account`}>
                {item("account", <SettingsTile icon={UserIcon} tone="blue" />)}
                {account && <PhoneSignOut row />}
              </SettingsGroup>
            </div>
          )}
        </>
      )}
    </aside>
  );
}
