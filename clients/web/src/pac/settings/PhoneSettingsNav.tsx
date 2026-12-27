import type { ServerProvider } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import {
  BellIcon,
  ChevronLeftIcon,
  CircleArrowUpIcon,
  CloudIcon,
  EllipsisIcon,
  HandIcon,
  ImagePlayIcon,
  InfoIcon,
  ListChecksIcon,
  LockKeyholeIcon,
  OrbitIcon,
  SunIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { updateDesktop } from "../desktop/desktopStore";
import { DesktopGlyph } from "../desktop/glyphs";
import { pacPagePath } from "../pages.logic";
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
import { SettingsGroup, SettingsLink, SettingsTile } from "./PhoneSettingsRows";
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
      case "my-pac":
        return gt`My cloud computer`;
      default:
        return m(pacSettingsSection(id).label);
    }
  };
  const detailTitle = ({ section, rest }: PacSettingsLocation) => {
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
  const [fromMore, setFromMore] = useState(false);
  const [query, setQuery] = useState("");
  const nested =
    (section === "appearance" && (rest === "desktop" || rest === "themes")) ||
    (section === "my-pac" && rest === "manage") ||
    (section === "about" && !!rest) ||
    (section === "agents" && (rest === "add" || rest.startsWith("manage/")));
  const open = (path: string, hash?: string) => {
    setFromMore(list === "more");
    props.onOpen(path, hash);
  };
  const back = () => {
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
  usePhonePageBack(props.overview || (props.companion && !query) ? null : back);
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
              <SettingsGroup>
                {item("my-pac", <SettingsTile icon={CloudIcon} tone="cloud" />, computer?.label)}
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
            </div>
          )}
        </>
      )}
    </aside>
  );
}
