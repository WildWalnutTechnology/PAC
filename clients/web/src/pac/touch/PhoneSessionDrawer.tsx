import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import type { EnvironmentId } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { FilePenLineIcon } from "lucide-react";
import { use, useEffect, useRef, useState } from "react";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { Sheet, SheetPopup, SheetTitle } from "~/components/ui/sheet";
import { composerDraftHasUserContent, DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { useProjects, useServerConfigs } from "~/state/entities";
import { isBotProject } from "../bots/botProjects.logic";
import { usePhonePageBack } from "../shell/PhoneNavigation";
import { PAC_SPACE_NAME, usePacSpaceEnabled } from "../spaceFeature";
import { PhoneSpaceList } from "../space/PhoneSpaceLibrary";
import { pacHaptic } from "../shell/pacPhone";
import {
  isLibrarySection,
  PHONE_LIBRARY_EVENT,
  PHONE_LIBRARY_DISMISS,
  PhoneDrawerContext,
  type PhoneLibrarySection,
} from "./navigation";
import { DuoWorkOrigin, type LibraryOrigin } from "./phoneWorkNavigation";
import { TouchLibrary } from "./TouchLibrary";
import "./phoneSessionDrawer.css";

function UnsentDrafts({
  computer,
  section,
}: {
  computer: EnvironmentId;
  section: "work" | "chats";
}) {
  const gt = useGT();
  const router = useRouter();
  const drawer = use(PhoneDrawerContext);
  const root = useServerConfigs().get(computer)?.scratchWorkspaceRoot;
  const projects = new Map(
    useProjects()
      .filter(
        (project) =>
          project.environmentId === computer &&
          !project.archivedAt &&
          !isBotProject(project) &&
          isScratchProject(project, root) === (section === "chats"),
      )
      .map((project) => [project.id, project]),
  );
  const sessions = useComposerDraftStore((state) => state.draftThreadsByThreadKey);
  const drafts = useComposerDraftStore((state) => state.draftsByThreadKey);
  const rows = Object.entries(sessions)
    .filter(
      ([id, session]) =>
        session.environmentId === computer &&
        !session.promotedTo &&
        projects.has(session.projectId) &&
        composerDraftHasUserContent(drafts[id]),
    )
    .reverse();
  if (!rows.length) return null;
  return (
    <Menu>
      <MenuTrigger
        render={
          <button
            type="button"
            data-phone-drafts=""
            aria-label={gt`Unsent draft` + " (" + rows.length + ")"}
          />
        }
      >
        <FilePenLineIcon size={16} aria-hidden />
        <span className="truncate">{gt`Unsent draft`}</span> {rows.length}
      </MenuTrigger>
      <MenuPopup side="bottom" align="start">
        {rows.map(([id, session]) => (
          <MenuItem
            key={id}
            onClick={() => {
              drawer?.close();
              void router.navigate({
                to: "/draft/$draftId",
                params: { draftId: DraftId.make(id) },
              });
            }}
          >
            <span className="max-w-56 truncate" dir="auto">
              {section === "work" && projects.get(session.projectId)?.title + " · "}
              {drafts[id]?.prompt.trim() || gt`Unsent draft`}
            </span>
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

/** Keep the current composer mounted while browsing. Only a destination changes the URL. */
export function PhoneSessionDrawer({ computer }: { computer: EnvironmentId }) {
  const gt = useGT();
  const router = useRouter();
  const drawer = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const spaceEnabled = usePacSpaceEnabled();
  const [selected, setSection] = useState<PhoneLibrarySection | "space">("chats");
  const section = selected === "space" && !spaceEnabled ? "work" : selected;
  const working = section === "work" || section === "space";
  const [work, setWork] = useState<LibraryOrigin>({ computer, section: "work", hash: "" });
  const close = () => setOpen(false);
  usePhonePageBack(open ? close : null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- session and embedded Bot headers share this single drawer across route boundaries.
  useEffect(() => {
    const show = (event: Event) => {
      if (!(event instanceof CustomEvent) || !isLibrarySection(event.detail)) return;
      event.preventDefault();
      setSection(event.detail);
      setOpen(true);
    };
    window.addEventListener(PHONE_LIBRARY_EVENT, show);
    const dismiss = () => setOpen(false);
    window.addEventListener(PHONE_LIBRARY_DISMISS, dismiss);
    const unsubscribe = router.subscribe("onBeforeNavigate", dismiss);
    return () => {
      unsubscribe();
      window.removeEventListener(PHONE_LIBRARY_EVENT, show);
      window.removeEventListener(PHONE_LIBRARY_DISMISS, dismiss);
    };
  }, [router]);
  const tabs = working
    ? ([
        ["work", gt({ context: "PAC sidebar view: the workspace" })`Work`],
        ...(spaceEnabled ? [["space", PAC_SPACE_NAME] as const] : []),
      ] as const)
    : ([
        ["chats", gt({ context: "PAC sidebar view: conversations" })`Chats`],
        ["assistants", "Bot"],
      ] as const);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetPopup
        side="left"
        ref={drawer}
        initialFocus={drawer}
        showCloseButton={false}
        data-phone-session-drawer={working ? "work" : "chats"}
      >
        <SheetTitle className="sr-only">{gt`Navigation`}</SheetTitle>
        <header>
          <nav aria-label={gt`Navigation`}>
            {tabs.map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={id === section}
                onClick={() => {
                  pacHaptic("selection");
                  setSection(id);
                }}
              >
                {label}
              </button>
            ))}
          </nav>
        </header>
        <button data-phone-drawer-return="" type="button" aria-label={gt`Close`} onClick={close} />
        <PhoneDrawerContext
          value={{
            close,
            drafts: (section === "work" || section === "chats") && (
              <UnsentDrafts section={section} computer={computer} />
            ),
          }}
        >
          <DuoWorkOrigin value={{ origin: work, change: setWork }}>
            {section === "space" ? <PhoneSpaceList /> : <TouchLibrary section={section} />}
          </DuoWorkOrigin>
        </PhoneDrawerContext>
      </SheetPopup>
    </Sheet>
  );
}
