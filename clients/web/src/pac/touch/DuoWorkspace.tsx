import { useGT } from "gt-react";
import { PanelLeftIcon } from "lucide-react";
import { Activity, use, useState, type ReactNode } from "react";
import { useDesktopMinute } from "../desktop/useDesktopWidget";
import { PacBadgeCounts } from "../shell/PacNavigationBadges";
import { PhoneCompanion } from "../shell/PhoneNavigation";
import type { DuoLayout } from "./duoLayout";
import { PhoneTaskList } from "./PhoneTaskOverview";
import { useTodayTaskSource } from "./PhoneTodayTasks";
import { TouchDock } from "./TouchDock";
import type { DockSection } from "./TouchIcon";
import { TouchLibrary } from "./TouchLibrary";
import { DuoWorkOrigin, type LibraryOrigin } from "./phoneWorkNavigation";
import { usePhoneBotActivity } from "./usePhoneTaskFeed";
import { usePacApi } from "../usePacApi";
import "./duo.css";
import "./duoLandscape.css";

/** The route still owns the detail. Keep the list mounted across open, close,
 * search and selection so no transition has to reconstruct its local state. */
export function DuoWorkspace({
  layout,
  section,
  library,
  origin,
  change,
  back,
  home,
}: {
  layout: DuoLayout;
  section: DockSection | null;
  library: boolean;
  origin: LibraryOrigin | null;
  change: (next: LibraryOrigin) => void;
  back: ReactNode;
  home: boolean;
}) {
  const gt = useGT();
  const counts = use(PacBadgeCounts);
  const [focus, setFocus] = useState(false);
  const canFocus =
    !library &&
    layout.split === "columns" &&
    !layout.folded &&
    section !== null &&
    section !== "files";
  const paired = !!layout.split && !(canFocus && focus);
  if (home) return null;
  return (
    <>
      <nav data-duo-navigation="" aria-label={gt`Pac sections`}>
        {back}
        {canFocus && (
          <button
            type="button"
            data-duo-focus=""
            data-pac-phone-circle=""
            aria-label={gt`Toggle Sidebar`}
            aria-expanded={paired}
            onClick={() => setFocus(!focus)}
          >
            <PanelLeftIcon size={21} />
          </button>
        )}
        <TouchDock side={section} counts={counts} />
      </nav>
      {section && section !== "files" && (
        <Activity mode={paired || library ? "visible" : "hidden"}>
          <aside
            data-duo-library={library ? "root" : "detail"}
            data-duo-paired={paired || undefined}
          >
            <PhoneCompanion value={!library}>
              <DuoWorkOrigin value={library ? null : { origin, change }}>
                <TouchLibrary section={section} />
              </DuoWorkOrigin>
            </PhoneCompanion>
          </aside>
        </Activity>
      )}
    </>
  );
}

/** A list with no selection shows real pending work, without opening a
 * conversation, marking it read or changing the user's navigation history. */
export function DuoOverview() {
  const panel = useTodayTaskSource(useDesktopMinute().getTime());
  const api = usePacApi();
  const bots = usePhoneBotActivity(api);
  return <PhoneTaskList panel={panel} bots={bots} companion api={api} />;
}
