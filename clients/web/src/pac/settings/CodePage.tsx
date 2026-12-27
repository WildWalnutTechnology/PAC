import { useNavigate, useSearch } from "@tanstack/react-router";
import { useGT } from "gt-react";

import { BrowserSettingsPanel } from "~/components/settings/IntegrationsSettings";
import { ProjectsSettings } from "~/components/settings/ProjectsSettings";
import { SettingsScopeProvider } from "~/components/settings/SettingsScopeContext";
import { SourceControlSettingsPanel } from "~/components/settings/SourceControlSettings";
import { WorktreesSettingsPanel } from "~/components/settings/WorktreesSettings";
import {
  validateSettingsScopeSearch,
  type SettingsScopeSearch,
} from "~/components/settings/settingsScope";

import { pacPagePath } from "../pages.logic";
import { usePacComputer } from "../usePacApi";
import type { PacSettingsPageProps } from "./index";
import { BrowserConfigLine } from "./MyPacBrowser";
import {
  PillButton,
  ScopeTag,
  SettingsBlock,
  SettingsLine,
  SettingsPageBody,
  SettingsTabs,
} from "./ui";

const CODE_TABS = ["source-control", "worktrees", "projects", "browser"] as const;
type CodeTab = (typeof CODE_TABS)[number];

function resolveCodeTab(rest: string): CodeTab {
  const head = rest.split("/")[0] ?? "";
  return (CODE_TABS as readonly string[]).includes(head) ? (head as CodeTab) : "source-control";
}

/**
 * 开发环境: source control accounts & PR rules, Git worktrees, per-project actions & scripts,
 * and the browsers an Agent uses.
 */
export default function CodePage({ rest }: PacSettingsPageProps) {
  const gt = useGT();
  const navigate = useNavigate();
  const { computer } = usePacComputer();
  const search = validateSettingsScopeSearch(useSearch({ strict: false }));
  const tab = !rest && (search.project || search.checkout) ? "projects" : resolveCodeTab(rest);
  const differentComputer = search.machine && search.machine !== computer?.environmentId;
  const setProject = (next: SettingsScopeSearch) =>
    void navigate({ to: pacPagePath("settings", "code/projects"), search: next });

  return (
    <SettingsPageBody
      title={gt({
        context: "PAC settings section: source control, worktrees, projects and the browser",
      })`Dev environment`}
      tag={<ScopeTag scope="computer" computer={computer} />}
    >
      <SettingsTabs
        label={gt`Dev environment sections`}
        value={tab}
        tabs={[
          { id: "source-control", label: gt`Source control & PRs` },
          { id: "worktrees", label: gt`Worktrees` },
          { id: "projects", label: gt`Projects & scripts` },
          {
            id: "browser",
            label: gt({ context: "PAC settings section: built-in browser" })`Browser`,
          },
        ]}
        onChange={(next) =>
          void navigate({ to: pacPagePath("settings", `code/${next}`), search, replace: true })
        }
      />

      {tab === "source-control" ? <SourceControlSettingsPanel /> : null}
      {tab === "worktrees" ? <WorktreesSettingsPanel /> : null}
      {tab === "projects" && differentComputer ? (
        <SettingsLine
          title={gt`This link is for a different computer`}
          description={gt`Choose a project on this computer to edit its settings.`}
          control={<PillButton onClick={() => setProject({})}>{gt`Choose a project`}</PillButton>}
        />
      ) : tab === "projects" ? (
        <SettingsScopeProvider
          search={{ ...search, machine: computer?.environmentId }}
          singleEnvironment
          embedded
          onChange={(next) => setProject({ ...next, machine: computer?.environmentId })}
        >
          <ProjectsSettings />
        </SettingsScopeProvider>
      ) : null}
      {tab === "browser" ? (
        <>
          <SettingsBlock title={gt`Cloud browser`}>
            <BrowserConfigLine />
          </SettingsBlock>
          <BrowserSettingsPanel />
        </>
      ) : null}
    </SettingsPageBody>
  );
}
