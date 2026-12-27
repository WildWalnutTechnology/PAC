import type { AiosInventory } from "./useAiosInventory";
import { marketCompanions, repositoryMcps } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { ChevronLeftIcon, ExternalLinkIcon, FolderIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Spinner } from "~/components/ui/spinner";

import { ExtensionIcon } from "../settings/ExtensionIcon";
import { PillButton, SettingsNote } from "../settings/ui";
import { usePacCompact } from "../shell/pacPhone";
import { PhoneAiosSearch } from "./PhoneMemoryChrome";
import {
  companionKeys,
  marketServer,
  type CuratedExtension,
  type Repository,
} from "./extensionCatalog.logic";
import {
  defaultGitBranch,
  fetchPublicGitHub,
  readSkillTree,
  repositoryApiUrl,
  type SkillFolder,
} from "./githubSkills.logic";

type Result = ReturnType<typeof readSkillTree> | "limit" | "unsupported" | "failed";

async function listFolders(repo: Repository, signal: AbortSignal): Promise<Result> {
  const url = repositoryApiUrl(repo);
  const info = await fetchPublicGitHub(url, signal);
  if (!info.ok) return info.status === 403 || info.status === 429 ? "limit" : "failed";
  const defaultBranch = defaultGitBranch(repo, await info.json());
  if (!defaultBranch) return "unsupported";
  const branch = repo.folder?.branch ?? defaultBranch;
  const tree = await fetchPublicGitHub(
    new URL(url.href + "/git/trees/" + branch + "?recursive=1"),
    signal,
  );
  if (!tree.ok) return tree.status === 403 || tree.status === 429 ? "limit" : "failed";
  const listing = readSkillTree(repo, branch, await tree.json());
  const folder = repo.folder;
  return folder
    ? {
        ...listing,
        folders: listing.folders.filter(
          (item) => item.path === folder.path || item.path.startsWith(folder.path + "/"),
        ),
      }
    : listing;
}

/** Only mounted after an explicit click. Choosing a folder opens the usual ACO confirmation. */
export function GitHubSkillsDialog(props: {
  readonly repo: Repository;
  readonly inventory: AiosInventory;
  readonly entries: ReadonlyMap<string, CuratedExtension>;
  readonly onClose: () => void;
  readonly onChoose: (items: CuratedExtension[]) => void;
}) {
  const gt = useGT();
  const compact = usePacCompact();
  const { repo } = props;
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(30);
  const [busy, setBusy] = useState(false);
  const controllerRef = useRef<AbortController | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the file listing of the public repository the user opened
  useEffect(() => {
    const controller = new AbortController();
    controllerRef.current = controller;
    void listFolders(repo, controller.signal).then(
      (listing) => {
        if (!controller.signal.aborted) setResult(listing);
      },
      () => {
        if (!controller.signal.aborted) setResult("failed");
      },
    );
    return () => controller.abort();
  }, [repo]);

  const choose = async (folder: SkillFolder) => {
    const signal = controllerRef.current?.signal;
    if (!signal) return;
    setBusy(true);
    const read = async (path: string) => {
      const url = new URL(repositoryApiUrl(repo).href + "/contents/" + path);
      url.searchParams.set("ref", folder.branch);
      const response = await fetchPublicGitHub(url, signal, true);
      return response.ok ? response.text() : "";
    };
    const markdown = await read(
      folder.path === "SKILL.md" ? folder.path : folder.path + "/SKILL.md",
    ).catch(() => "");
    const config = folder.config;
    const servers = config
      ? await read(config)
          .then((text) => repositoryMcps(repo.title + "/" + config, JSON.parse(text)))
          .catch(() => [])
      : [];
    if (signal.aborted) return;
    const name =
      /^name:\s*["']?([\w-]+)["']?\s*$/mu.exec(markdown)?.[1] ??
      (folder.path === "SKILL.md" ? repo.title : folder.path).split("/").at(-1)!;
    const companions = companionKeys(marketCompanions(name, markdown));
    const item: CuratedExtension = {
      kind: "skill",
      name,
      title: name,
      url: folder.git,
      key: folder.git,
      description: "",
      companions,
    };
    props.onChoose([
      item,
      ...companions.flatMap((key) => props.entries.get(key) ?? []),
      ...servers.flatMap((server) => marketServer(server) ?? []),
    ]);
  };
  const list = typeof result === "object" ? result : null;
  const filter = (value: string) => {
    setQuery(value);
    setLimit(30);
  };
  const term = query.trim().toLowerCase();
  const matches = list?.folders.filter((item) => item.path.toLowerCase().includes(term)) ?? [];
  const note =
    result === "limit"
      ? gt`GitHub’s search limit was reached. Try again later or browse the catalog.`
      : result === "unsupported"
        ? gt`This repository or its default branch is not supported. Check the project on GitHub.`
        : result === "failed"
          ? gt`Could not list the skills in this repository. Check the connection and try again.`
          : list && list.folders.length === 0
            ? gt`No installable SKILL.md files were found.`
            : list && !matches.length
              ? gt`No matching folders.`
              : null;
  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
      <DialogPopup data-pac-task-dialog="" className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{compact ? gt`Browse skills` : repo.title}</DialogTitle>
          {compact && (
            <>
              <button
                type="button"
                data-pac-phone-circle=""
                aria-label={gt`Back`}
                onClick={props.onClose}
              >
                <ChevronLeftIcon size={20} />
              </button>
              <a
                data-pac-phone-circle=""
                href={"https://github.com/" + repo.title}
                target="_blank"
                rel="noreferrer"
                aria-label={gt`GitHub repository`}
              >
                <ExternalLinkIcon size={20} />
              </a>
              <div data-aios-repository="">
                <ExtensionIcon kind="repo" id="github" size="lg" />
                <div className="min-w-0 wrap-anywhere">
                  <h2>{repo.title.replace("/", " / ")}</h2>
                  <p>{list?.folders[0]?.branch ?? repo.folder?.branch}</p>
                </div>
              </div>
            </>
          )}
          <DialogDescription>{gt`Review SKILL.md and the files in its folder on GitHub before choosing a skill. These files come from the repository owner.`}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-3">
            {list && list.folders.length > 0 ? (
              compact ? (
                <PhoneAiosSearch label={gt`Filter skill folders`} value={query} onChange={filter} />
              ) : (
                <Input
                  type="search"
                  aria-label={gt`Filter skill folders`}
                  placeholder={gt`Filter skill folders`}
                  value={query}
                  onChange={(event) => filter(event.target.value)}
                />
              )
            ) : null}
            {result === null || busy ? <Spinner size="sm" /> : null}
            {list?.partial && (
              <SettingsNote
                boxed
              >{gt`GitHub returned a partial file list or some folders are unsupported.`}</SettingsNote>
            )}
            {note && <SettingsNote boxed>{note}</SettingsNote>}
            <div className="divide-y divide-foreground/10">
              {matches.slice(0, limit).map((item) => (
                <div key={item.git} data-aios-folder="" className="flex items-center gap-3 py-2">
                  {compact && <FolderIcon size={54} strokeWidth={1.1} aria-hidden="true" />}
                  <a
                    href={item.file}
                    target="_blank"
                    rel="noreferrer"
                    className="min-w-0 flex-1 text-sm text-pac-chart-blue underline-offset-2 hover:underline wrap-anywhere"
                  >
                    {compact ? (
                      <>
                        <strong>{item.path.split("/").at(-1)}</strong>
                        {item.path.includes("/") && <span>{item.path}</span>}
                      </>
                    ) : (
                      <>
                        {item.path}
                        <ExternalLinkIcon className="ml-1 inline size-3.5" />
                      </>
                    )}
                  </a>
                  {props.inventory.skills.data?.skills.some(
                    (installed) => installed.git === item.git,
                  ) ? (
                    <span className="text-sm text-muted-foreground">{gt`Installed`}</span>
                  ) : (
                    <PillButton
                      disabled={busy}
                      onClick={() => void choose(item)}
                    >{gt`Choose`}</PillButton>
                  )}
                </div>
              ))}
            </div>
            {matches.length > limit && (
              <PillButton onClick={() => setLimit(limit + 30)}>{gt`Load more`}</PillButton>
            )}
          </div>
        </DialogPanel>
        {!compact && (
          <DialogFooter>
            <Button variant="outline" onClick={props.onClose}>{gt`Close`}</Button>
          </DialogFooter>
        )}
      </DialogPopup>
    </Dialog>
  );
}
