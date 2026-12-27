import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";

import { ChatSettingsPanel, DiffsSettingsPanel } from "~/components/settings/SettingsPanels";

import { pacPagePath } from "../pages.logic";
import { usePacCompact } from "../shell/pacPhone";
import { usePacComputer } from "../usePacApi";
import type { PacSettingsPageProps } from "./index";
import { panelModule, SettingsPanel } from "./panels";
import { PillButton, ScopeTag, SettingsLine, SettingsPageBody, SettingsTabs } from "./ui";

const WORKSPACE_TABS = ["chat", "diffs", "keybindings", "voice", "snap-shot"] as const;
type WorkspaceTab = (typeof WORKSPACE_TABS)[number];

const keybindings = panelModule(() =>
  import("~/components/settings/KeybindingsSettings").then((m) => ({
    default: m.KeybindingsSettingsPanel,
  })),
);
const voice = panelModule(() =>
  import("~/components/settings/VoiceSettingsPanel").then((m) => ({
    default: m.VoiceSettingsPanel,
  })),
);
const touchScreenshots = panelModule(() => import("../touch/CaptureSettings"));
const screenshots = panelModule(() =>
  import("~/components/settings/SnapShotSettings").then((m) => ({ default: m.SnapShotSettings })),
);

function resolveWorkspaceTab(rest: string): WorkspaceTab {
  const head = rest.split("/")[0] ?? "";
  return (WORKSPACE_TABS as readonly string[]).includes(head) ? (head as WorkspaceTab) : "chat";
}

/**
 * 对话与输入: chat interaction, code diffs, keyboard shortcuts, voice dictation and screenshots.
 * All saved on this client so the user has one place for everyday workspace preferences.
 */
export default function WorkspacePage({ rest }: PacSettingsPageProps) {
  const gt = useGT();
  const navigate = useNavigate();
  const { computer } = usePacComputer();
  const tab = resolveWorkspaceTab(rest);
  const phone = usePacCompact();
  const touchHelp = phone
    ? {
        send: gt`Tap Send on the touchscreen. This shortcut applies to a hardware keyboard.`,
        followUp: gt`Queue waits for the current reply to finish. Steer sends your message to the agent immediately.`,
        sideThread: gt`Choose where subagents, side chats and linked conversations open when you tap them.`,
      }
    : undefined;
  const advanced = tab === "keybindings" || tab === "snap-shot";
  const capturePanel = window.__pacFormFactor !== undefined ? touchScreenshots : screenshots;

  return (
    <SettingsPageBody
      title={gt({
        context: "PAC settings section: chat, diffs, shortcuts, voice and screenshots",
      })`Chat & input`}
      tag={<ScopeTag scope="client" computer={computer} />}
    >
      {phone ? (
        <>
          <SettingsTabs
            label={gt`Chat & input sections`}
            value={advanced ? "keybindings" : tab}
            tabs={[
              { id: "chat", label: gt`Chat` },
              { id: "diffs", label: gt`Code diffs` },
              { id: "voice", label: gt`Voice`, preload: voice.preload },
              { id: "keybindings", label: gt`Advanced`, preload: keybindings.preload },
            ]}
            onChange={(next) =>
              void navigate({ to: pacPagePath("settings", `workspace/${next}`), replace: true })
            }
          />
          {advanced && (
            <SettingsTabs
              label={gt`Advanced`}
              value={tab}
              tabs={[
                { id: "keybindings", label: gt`Keyboard shortcuts`, preload: keybindings.preload },
                { id: "snap-shot", label: gt`Screenshots`, preload: capturePanel.preload },
              ]}
              onChange={(next) =>
                void navigate({ to: pacPagePath("settings", `workspace/${next}`), replace: true })
              }
            />
          )}
        </>
      ) : (
        <SettingsTabs
          label={gt`Chat & input sections`}
          value={tab}
          tabs={[
            { id: "chat", label: gt`Chat` },
            { id: "diffs", label: gt`Code diffs` },
            { id: "keybindings", label: gt`Keyboard shortcuts`, preload: keybindings.preload },
            { id: "voice", label: gt`Voice`, preload: voice.preload },
            { id: "snap-shot", label: gt`Screenshots`, preload: capturePanel.preload },
          ]}
          onChange={(next) =>
            void navigate({ to: pacPagePath("settings", `workspace/${next}`), replace: true })
          }
        />
      )}

      {tab === "chat" ? <ChatSettingsPanel touchHelp={touchHelp} /> : null}
      {tab === "diffs" ? <DiffsSettingsPanel /> : null}
      {tab === "keybindings" && (
        <>
          <SettingsLine
            title={gt`Send shortcut`}
            description={touchHelp?.send ?? gt`Choose when Enter sends a message in Chat.`}
            control={
              <PillButton
                onClick={() =>
                  void navigate({
                    to: pacPagePath("settings", "workspace/chat"),
                    hash: "send-shortcut",
                    hashScrollIntoView: false,
                  })
                }
              >
                {gt`Set send shortcut`}
              </PillButton>
            }
          />
          <SettingsPanel panel={keybindings} />
        </>
      )}
      {tab === "voice" ? <SettingsPanel panel={voice} /> : null}
      {tab === "snap-shot" ? <SettingsPanel panel={capturePanel} /> : null}
    </SettingsPageBody>
  );
}
