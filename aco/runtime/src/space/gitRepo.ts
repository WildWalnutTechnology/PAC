import type { SpaceGitCommitSummary, SpaceIssue } from "@t3tools/pac-contracts";

import { openPacDb, type PacDb } from "../store/sqlite.ts";
import { nowIso, PacHttpError } from "../util.ts";

const DEFAULT_OWNER = "pac-owner";

// Historical migrations are preserved in order so existing `space-git.sqlite` databases open cleanly.
const MIGRATIONS = [
  `
  CREATE TABLE git_repos (
    space_id TEXT PRIMARY KEY,
    owner TEXT NOT NULL,
    slug TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    visibility TEXT NOT NULL DEFAULT 'private',
    default_branch TEXT NOT NULL DEFAULT 'main',
    bare_path TEXT NOT NULL,
    worktree_path TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE git_issues (
    space_id TEXT NOT NULL,
    number INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('open', 'closed')),
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    author TEXT NOT NULL,
    labels_json TEXT NOT NULL DEFAULT '[]',
    assignee TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    closed_at TEXT,
    PRIMARY KEY (space_id, number)
  );

  CREATE TABLE git_issue_comments (
    id TEXT PRIMARY KEY,
    space_id TEXT NOT NULL,
    issue_number INTEGER NOT NULL,
    author TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX git_issue_comments_idx ON git_issue_comments (space_id, issue_number, created_at);

  CREATE TABLE git_pulls (
    space_id TEXT NOT NULL,
    number INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('open', 'merged', 'closed')),
    draft INTEGER NOT NULL DEFAULT 0,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    author TEXT NOT NULL,
    head_branch TEXT NOT NULL,
    base_branch TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    merged_at TEXT,
    merged_by TEXT,
    PRIMARY KEY (space_id, number)
  );

  CREATE TABLE git_pull_reviews (
    id TEXT PRIMARY KEY,
    space_id TEXT NOT NULL,
    pull_number INTEGER NOT NULL,
    author TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('comment', 'approved', 'changes_requested')),
    body TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
  CREATE INDEX git_pull_reviews_idx ON git_pull_reviews (space_id, pull_number, created_at);

  CREATE TABLE git_action_runs (
    id TEXT PRIMARY KEY,
    space_id TEXT NOT NULL,
    workflow_name TEXT NOT NULL,
    workflow_path TEXT NOT NULL,
    ref TEXT NOT NULL,
    commit_sha TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed')),
    conclusion TEXT,
    triggered_by TEXT NOT NULL,
    logs TEXT NOT NULL DEFAULT '',
    started_at TEXT NOT NULL,
    finished_at TEXT
  );
  CREATE INDEX git_action_runs_idx ON git_action_runs (space_id, started_at DESC);

  CREATE TABLE git_releases (
    id TEXT PRIMARY KEY,
    space_id TEXT NOT NULL,
    tag TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    target_ref TEXT NOT NULL,
    author TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (space_id, tag)
  );
  `,
  "ALTER TABLE git_issues ADD COLUMN source TEXT;",
  `ALTER TABLE git_issues ADD COLUMN source_ref TEXT;
   ALTER TABLE git_issues ADD COLUMN updated_by_member_id TEXT;`,
];

export function parseCommitLine(line: string): SpaceGitCommitSummary | null {
  const parts = line.split("\x1f");
  if (parts.length < 5) return null;
  const hash = parts[0]!.trim();
  if (!hash) return null;
  return {
    hash,
    shortHash: parts[1]!.trim() || hash.slice(0, 7),
    author: parts[2]!.trim() || DEFAULT_OWNER,
    date: parts[3]!.trim(),
    message: parts[4]!.trim(),
  };
}

export class SpaceGitService {
  private readonly db: PacDb;

  constructor(dataDir: string) {
    this.db = openPacDb(dataDir, "space-git.sqlite", "space-git", MIGRATIONS);
  }

  close(): void {
    this.db.close();
  }

  listIssues(spaceId: string, includeSources = false): SpaceIssue[] {
    return this.db.all<SpaceIssue>(
      `SELECT number,title,body,state,source,author,created_at AS createdAt,updated_at AS updatedAt
       ${includeSources ? ",source_ref AS sourceRef,updated_by_member_id AS updatedByMemberId" : ""}
       FROM git_issues WHERE space_id=? ORDER BY number DESC`,
      spaceId,
    );
  }

  createIssue(
    spaceId: string,
    title: string,
    body: string,
    source: NonNullable<SpaceIssue["source"]>,
    author: string,
    sourceRef?: string,
  ): SpaceIssue {
    return this.db.transaction(() => {
      const now = nowIso();
      return this.db.get<SpaceIssue>(
        `INSERT INTO git_issues (space_id,number,state,title,body,author,source,source_ref,created_at,updated_at)
         SELECT ?,COALESCE(MAX(number),0)+1,'open',?,?,?,?,?,?,? FROM git_issues WHERE space_id=?
         RETURNING number,title,body,state,source,author`,
        spaceId,
        title,
        body,
        author,
        source,
        sourceRef ?? null,
        now,
        now,
        spaceId,
      )!;
    });
  }

  setIssueState(
    spaceId: string,
    number: number,
    state: SpaceIssue["state"],
    memberId: string,
  ): SpaceIssue {
    const now = nowIso();
    const issue = this.db.get<SpaceIssue>(
      `UPDATE git_issues SET state=?,updated_at=?,closed_at=?,updated_by_member_id=? WHERE space_id=? AND number=?
       RETURNING number,title,body,state,source,author`,
      state,
      now,
      state === "closed" ? now : null,
      memberId,
      spaceId,
      number,
    );
    if (!issue) throw new PacHttpError(404, "not_found", "Issue not found.");
    return issue;
  }
}
