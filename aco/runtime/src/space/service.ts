import type {
  ProjectLayoutSnapshot,
  SpaceDetail,
  SpaceInvite,
  SpaceInviteRole,
  SpaceMember,
  SpaceSummary,
  SpaceSyncCommit,
  SpaceSyncMemoryItem,
  SpaceSyncSourceKind,
} from "@t3tools/pac-contracts";

import { openPacDb, type PacDb } from "../store/sqlite.ts";
import { nowIso, PacHttpError, randomId, sha256 } from "../util.ts";

const migrations = [
  `
  CREATE TABLE spaces (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE TABLE members (
    space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    principal TEXT NOT NULL,
    name TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('owner', 'editor', 'viewer')),
    PRIMARY KEY (space_id, id), UNIQUE (space_id, principal)
  );
  CREATE INDEX members_principal ON members (principal, space_id);
  CREATE TABLE cards (
    space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    data TEXT NOT NULL,
    PRIMARY KEY (space_id, id)
  );
  `,
  `
  CREATE TABLE invites (
    digest TEXT PRIMARY KEY,
    space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('editor', 'viewer')),
    expires_at INTEGER NOT NULL,
    redeemed_by TEXT
  );
  `,
  `ALTER TABLE cards ADD COLUMN preview BLOB;`,
  `ALTER TABLE spaces ADD COLUMN project_id TEXT;
   CREATE UNIQUE INDEX spaces_project ON spaces(project_id) WHERE project_id IS NOT NULL;`,
  `ALTER TABLE cards ADD COLUMN operation_key TEXT;
   CREATE UNIQUE INDEX cards_operation ON cards(space_id, operation_key) WHERE operation_key IS NOT NULL;`,
  `CREATE TABLE reused_window_operations (
     space_id TEXT NOT NULL, operation_key TEXT NOT NULL, card_id TEXT NOT NULL,
     PRIMARY KEY (space_id, operation_key),
     FOREIGN KEY (space_id, card_id) REFERENCES cards(space_id, id) ON DELETE CASCADE
   );`,
  `CREATE TABLE execution_grants (
     digest TEXT PRIMARY KEY, space_id TEXT NOT NULL, card_id TEXT NOT NULL,
     principal TEXT NOT NULL, dispatch_id TEXT NOT NULL, expires INTEGER NOT NULL,
     FOREIGN KEY(space_id, card_id) REFERENCES cards(space_id, id) ON DELETE CASCADE
   );
   CREATE TABLE execution_inbox (
     grant_key TEXT PRIMARY KEY, ticket TEXT NOT NULL UNIQUE, request TEXT NOT NULL,
     bot_task_id TEXT, expires INTEGER NOT NULL, next_poll INTEGER NOT NULL DEFAULT 0
   );`,
  `ALTER TABLE execution_grants ADD COLUMN revision INTEGER;`,
  `ALTER TABLE spaces ADD COLUMN overview TEXT NOT NULL DEFAULT '';
   ALTER TABLE spaces ADD COLUMN overview_revision INTEGER NOT NULL DEFAULT 0;`,
  `CREATE TABLE shared_transcripts (
    space_id TEXT NOT NULL, card_id TEXT NOT NULL, messages TEXT NOT NULL,
    PRIMARY KEY (space_id, card_id), FOREIGN KEY (space_id, card_id) REFERENCES cards(space_id, id) ON DELETE CASCADE
  );`,
  `CREATE TABLE peer_secrets(principal TEXT NOT NULL,server TEXT NOT NULL,secret TEXT NOT NULL,PRIMARY KEY(principal,server));
   CREATE TABLE remote_spaces(principal TEXT NOT NULL,id TEXT NOT NULL,server TEXT NOT NULL,spaceId TEXT NOT NULL,name TEXT NOT NULL,role TEXT NOT NULL,updatedAt TEXT NOT NULL,PRIMARY KEY(principal,id),UNIQUE(principal,server,spaceId));`,
  `ALTER TABLE remote_spaces ADD COLUMN provenance TEXT;`,
  `CREATE TABLE sync_commits (
     id TEXT PRIMARY KEY,
     space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
     author_id TEXT NOT NULL,
     author_name TEXT NOT NULL,
     source_computer TEXT,
     source_kind TEXT NOT NULL DEFAULT 'manual',
     source_ref TEXT,
     title TEXT NOT NULL,
     summary TEXT NOT NULL,
     memories_json TEXT NOT NULL DEFAULT '[]',
     files_json TEXT NOT NULL DEFAULT '[]',
     git_commit_hash TEXT,
     created_at TEXT NOT NULL
   );
   CREATE INDEX sync_commits_space_created ON sync_commits (space_id, created_at DESC);`,
  `CREATE TABLE project_layouts (
    principal TEXT PRIMARY KEY, revision INTEGER NOT NULL, layout TEXT NOT NULL
  );`,
];

interface SpaceActor {
  readonly principal: string;
  readonly name: string;
}

interface SyncCommitRow {
  readonly id: string;
  readonly spaceId: string;
  readonly authorId: string;
  readonly authorName: string;
  readonly sourceComputer: string | null;
  readonly sourceKind: string;
  readonly sourceRef: string | null;
  readonly title: string;
  readonly summary: string;
  readonly memoriesJson: string;
  readonly filesJson: string;
  readonly gitCommitHash: string | null;
  readonly createdAt: string;
}

export interface CreateSyncCommitInput {
  readonly title: string;
  readonly summary: string;
  readonly sourceComputer?: string | null;
  readonly sourceKind?: SpaceSyncSourceKind;
  readonly sourceRef?: string | null;
  readonly memories?: readonly SpaceSyncMemoryItem[];
  readonly files?: readonly string[];
  readonly gitCommitHash?: string | null;
}

function parseJsonArray<T>(raw: string): T[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function toSyncCommit(row: SyncCommitRow): SpaceSyncCommit {
  const kind =
    row.sourceKind === "session" ||
    row.sourceKind === "bot" ||
    row.sourceKind === "memory" ||
    row.sourceKind === "manual"
      ? row.sourceKind
      : "manual";
  return {
    id: row.id,
    spaceId: row.spaceId,
    authorId: row.authorId,
    authorName: row.authorName,
    sourceComputer: row.sourceComputer,
    sourceKind: kind,
    sourceRef: row.sourceRef,
    title: row.title,
    summary: row.summary,
    memories: parseJsonArray<SpaceSyncMemoryItem>(row.memoriesJson),
    files: parseJsonArray<string>(row.filesJson),
    gitCommitHash: row.gitCommitHash,
    createdAt: row.createdAt,
  };
}

export class SpaceService {
  private readonly db: PacDb;

  constructor(dataDir: string) {
    this.db = openPacDb(dataDir, "space.sqlite", "space", migrations);
  }

  close(): void {
    this.db.close();
  }

  projectLayout(actor: string): ProjectLayoutSnapshot {
    const row = this.db.get<{ revision: number; layout: string }>(
      "SELECT revision,layout FROM project_layouts WHERE principal=?",
      actor,
    );
    return row
      ? { ...JSON.parse(row.layout), revision: row.revision }
      : { revision: 0, groups: [], order: [] };
  }

  saveProjectLayout(actor: string, input: ProjectLayoutSnapshot): ProjectLayoutSnapshot {
    return this.db.transaction(() => {
      const current = this.projectLayout(actor);
      if (current.revision !== input.revision)
        throw new PacHttpError(409, "conflict", "Project groups changed.");
      const revision = current.revision + 1;
      const groups = input.groups.map(({ id, name, projects }) => ({ id, name, projects }));
      const order = input.order;
      this.db.run(
        `INSERT INTO project_layouts (principal,revision,layout) VALUES (?,?,?)
        ON CONFLICT(principal) DO UPDATE SET revision=excluded.revision,layout=excluded.layout`,
        actor,
        revision,
        JSON.stringify({ groups, order }),
      );
      return { revision, groups, order };
    });
  }

  list(principal: string): SpaceSummary[] {
    const local = this.db
      .all<SpaceSummary>(
        `SELECT s.id, s.name, m.role, s.project_id AS projectId, s.updated_at AS updatedAt
         FROM spaces s JOIN members m ON m.space_id = s.id
         WHERE m.principal = ? ORDER BY s.updated_at DESC, s.id`,
        principal,
      )
      .map((space) => ({
        ...space,
        members: this.db.all<SpaceMember>(
          "SELECT id, name, role FROM members WHERE space_id = ? ORDER BY role = 'owner' DESC, name, id",
          space.id,
        ),
      }));
    return [
      ...local,
      ...this.db
        .all<SpaceSummary & { provenance: string | null }>(
          "SELECT id,name,role,updatedAt,provenance FROM remote_spaces WHERE principal=? ORDER BY updatedAt DESC",
          principal,
        )
        .map(({ provenance, ...summary }) => ({
          ...summary,
          ...(provenance
            ? { sharedFrom: JSON.parse(provenance) as NonNullable<SpaceSummary["sharedFrom"]> }
            : {}),
        })),
    ];
  }

  /** Lists all Spaces hosted on this computer with member counts so the memory module can bind shared scopes. */
  listHostedSpaces(): Array<{
    id: string;
    name: string;
    projectId?: string | undefined;
    memberCount: number;
    role: "owner";
  }> {
    return this.db
      .all<{ id: string; name: string; projectId: string | null; memberCount: number }>(
        `SELECT s.id, s.name, s.project_id AS projectId,
          (SELECT count(*) FROM members m WHERE m.space_id = s.id) AS memberCount
         FROM spaces s ORDER BY s.updated_at DESC, s.id`,
      )
      .map((row) => ({
        id: row.id,
        name: row.name,
        ...(row.projectId ? { projectId: row.projectId } : {}),
        memberCount: row.memberCount,
        role: "owner" as const,
      }));
  }

  /** Lists recent sync commits for a Space bound to the given project (used by automatic recall). */
  listRecentCommitsForProject(projectId: string, limit = 5): SpaceSyncCommit[] {
    const space = this.db.get<{ id: string }>(
      "SELECT id FROM spaces WHERE project_id = ?",
      projectId,
    );
    if (!space) return [];
    return this.querySyncCommits(space.id, limit);
  }

  assertMemberAccess(principal: string, id: string): SpaceMember {
    return this.member(principal, id);
  }

  hasInvitationAccess(project: string, member: string | null) {
    const id = this.findProjectSpaceId(project);
    if (!id) return member === null;
    return (
      !!member &&
      !!this.db.get(
        "SELECT 1 FROM members WHERE space_id=? AND id=? AND role!='viewer'",
        id,
        member,
      )
    );
  }

  assertEditorAccess(principal: string, id: string): SpaceMember {
    return this.requireEditor(principal, id);
  }

  federationSecret(principal: string, server: string) {
    this.db.run(
      "INSERT OR IGNORE INTO peer_secrets VALUES (?,?,?)",
      principal,
      server,
      randomId(32),
    );
    return this.db.get<{ secret: string }>(
      "SELECT secret FROM peer_secrets WHERE principal=? AND server=?",
      principal,
      server,
    )!.secret;
  }

  rememberRemote(principal: string, server: string, space: SpaceDetail) {
    const id = "remote." + sha256(JSON.stringify([server, space.id])).slice(0, 32);
    this.db.run(
      "INSERT INTO remote_spaces(principal,id,server,spaceId,name,role,updatedAt,provenance) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(principal,id) DO UPDATE SET name=excluded.name,role=excluded.role,updatedAt=excluded.updatedAt,provenance=excluded.provenance",
      principal,
      id,
      server,
      space.id,
      space.name,
      space.role,
      space.updatedAt,
      JSON.stringify(
        space.sharedFrom ?? {
          server,
          computer: server,
          owner: space.members.find((m) => m.role === "owner")?.name ?? "",
        },
      ),
    );
    return id;
  }

  forgetRemote(principal: string, id: string) {
    this.db.run("DELETE FROM remote_spaces WHERE principal=? AND id=?", principal, id);
  }

  remoteMember(principal: string, id: string) {
    const row = this.db.get<{
      server: string;
      spaceId: string;
      secret: string;
      provenance: string | null;
    }>(
      "SELECT r.server,r.spaceId,s.secret,r.provenance FROM remote_spaces r JOIN peer_secrets s USING(principal,server) WHERE r.principal=? AND r.id=?",
      principal,
      id,
    );
    if (!row) throw new PacHttpError(404, "not_found", "Shared project not found.");
    const sharedFrom = row.provenance
      ? (JSON.parse(row.provenance) as NonNullable<SpaceSummary["sharedFrom"]>)
      : undefined;
    return { server: row.server, spaceId: row.spaceId, secret: row.secret, sharedFrom };
  }

  findProjectSpaceId(projectId: string): string | undefined {
    return this.db.get<{ id: string }>("SELECT id FROM spaces WHERE project_id=?", projectId)?.id;
  }

  projectSpaceId(projectId: string): string {
    return this.findProjectSpaceId(projectId) ?? `project-${sha256(projectId).slice(0, 32)}`;
  }

  create(actor: SpaceActor, name: string, projectId: string | null = null): SpaceDetail {
    const id = projectId ? this.projectSpaceId(projectId) : randomId();
    const updatedAt = nowIso();
    return this.db.transaction(() => {
      if (projectId !== null) {
        const existing = this.db.get<{ id: string }>(
          "SELECT id FROM spaces WHERE project_id = ?",
          projectId,
        );
        if (existing) return this.detail(actor.principal, existing.id);
      }
      this.db.run(
        "INSERT INTO spaces (id, name, updated_at, project_id) VALUES (?, ?, ?, ?)",
        id,
        name,
        updatedAt,
        projectId,
      );
      const member: SpaceMember = { id: randomId(), name: actor.name, role: "owner" };
      this.db.run(
        "INSERT INTO members (space_id, id, principal, name, role) VALUES (?, ?, ?, ?, ?)",
        id,
        member.id,
        actor.principal,
        member.name,
        member.role,
      );
      return {
        id,
        name,
        updatedAt,
        projectId,
        role: member.role,
        memberId: member.id,
        members: [member],
        commits: [],
      };
    });
  }

  detail(principal: string, id: string): SpaceDetail {
    const member = this.member(principal, id);
    const space = this.db.get<SpaceSummary>(
      "SELECT id, name, project_id AS projectId, updated_at AS updatedAt FROM spaces WHERE id = ?",
      id,
    );
    if (!space) throw new PacHttpError(404, "not_found", "Space not found.");
    return {
      ...space,
      role: member.role,
      memberId: member.id,
      members: this.db.all<SpaceMember>(
        "SELECT id, name, role FROM members WHERE space_id = ? ORDER BY role = 'owner' DESC, name, id",
        id,
      ),
      commits: this.querySyncCommits(id, 50),
    };
  }

  invite(principal: string, id: string, role: SpaceInviteRole): SpaceInvite {
    return this.db.transaction(() => {
      this.requireOwner(principal, id);
      const code = randomId(24);
      const now = Date.parse(nowIso());
      const expiresAt = now + 24 * 60 * 60 * 1000;
      this.db.run("DELETE FROM invites WHERE expires_at <= ?", now);
      this.db.run(
        "INSERT INTO invites (digest, space_id, role, expires_at) VALUES (?, ?, ?, ?)",
        sha256(code),
        id,
        role,
        expiresAt,
      );
      return { code, expiresAt };
    });
  }

  join(actor: SpaceActor, code: string, projectId: string | null = null): SpaceDetail {
    return this.db.transaction(() => {
      const digest = sha256(code);
      const invite = this.db.get<{
        spaceId: string;
        role: SpaceInviteRole;
        expiresAt: number;
        redeemedBy: string | null;
        projectId: string | null;
      }>(
        "SELECT i.space_id AS spaceId, i.role, i.expires_at AS expiresAt, i.redeemed_by AS redeemedBy, s.project_id AS projectId FROM invites i JOIN spaces s ON s.id = i.space_id WHERE i.digest = ?",
        digest,
      );
      if (
        !invite ||
        (projectId !== null && invite.projectId !== projectId) ||
        invite.expiresAt <= Date.parse(nowIso()) ||
        (invite.redeemedBy !== null && invite.redeemedBy !== actor.principal)
      ) {
        throw new PacHttpError(404, "not_found", "This invitation is invalid or has expired.");
      }
      if (invite.redeemedBy === null) {
        this.db.run(
          "INSERT INTO members (space_id, id, principal, name, role) VALUES (?, ?, ?, ?, ?) ON CONFLICT (space_id, principal) DO NOTHING",
          invite.spaceId,
          randomId(),
          actor.principal,
          actor.name,
          invite.role,
        );
        this.db.run("UPDATE invites SET redeemed_by = ? WHERE digest = ?", actor.principal, digest);
        this.touch(invite.spaceId);
      }
      return this.detail(actor.principal, invite.spaceId);
    });
  }

  removeMember(principal: string, id: string, memberId: string): void {
    this.db.transaction(() => {
      this.requireOwner(principal, id);
      const removed = this.db.run(
        "DELETE FROM members WHERE space_id = ? AND id = ? AND role != 'owner'",
        id,
        memberId,
      );
      if (removed.changes === 0) throw new PacHttpError(404, "not_found", "Member not found.");
      this.touch(id);
    });
  }

  createSyncCommit(
    principal: string,
    spaceId: string,
    input: CreateSyncCommitInput,
  ): SpaceSyncCommit {
    return this.db.transaction(() => {
      const actor = this.requireEditor(principal, spaceId);
      const id = randomId();
      const createdAt = nowIso();
      const sourceKind: SpaceSyncSourceKind = input.sourceKind ?? "manual";
      const memories = input.memories ?? [];
      const files = input.files ?? [];
      this.db.run(
        `INSERT INTO sync_commits (
           id, space_id, author_id, author_name, source_computer, source_kind, source_ref,
           title, summary, memories_json, files_json, git_commit_hash, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        spaceId,
        actor.id,
        actor.name,
        input.sourceComputer ?? null,
        sourceKind,
        input.sourceRef ?? null,
        input.title,
        input.summary,
        JSON.stringify(memories),
        JSON.stringify(files),
        input.gitCommitHash ?? null,
        createdAt,
      );
      this.touch(spaceId);
      return {
        id,
        spaceId,
        authorId: actor.id,
        authorName: actor.name,
        sourceComputer: input.sourceComputer ?? null,
        sourceKind,
        sourceRef: input.sourceRef ?? null,
        title: input.title,
        summary: input.summary,
        memories,
        files,
        gitCommitHash: input.gitCommitHash ?? null,
        createdAt,
      };
    });
  }

  private querySyncCommits(spaceId: string, limit: number): SpaceSyncCommit[] {
    const bounded = Math.min(Math.max(1, Math.round(limit)), 100);
    return this.db
      .all<SyncCommitRow>(
        `SELECT
           id,
           space_id AS spaceId,
           author_id AS authorId,
           author_name AS authorName,
           source_computer AS sourceComputer,
           source_kind AS sourceKind,
           source_ref AS sourceRef,
           title,
           summary,
           memories_json AS memoriesJson,
           files_json AS filesJson,
           git_commit_hash AS gitCommitHash,
           created_at AS createdAt
         FROM sync_commits
         WHERE space_id = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?`,
        spaceId,
        bounded,
      )
      .map(toSyncCommit);
  }

  private member(principal: string, id: string): SpaceMember {
    const member = this.db.get<SpaceMember>(
      "SELECT id, name, role FROM members WHERE space_id = ? AND principal = ?",
      id,
      principal,
    );
    if (!member) throw new PacHttpError(404, "not_found", "Space not found.");
    return member;
  }

  private requireEditor(principal: string, id: string): SpaceMember {
    const member = this.member(principal, id);
    if (member.role === "viewer") {
      throw new PacHttpError(403, "forbidden", "This member can only view this space.");
    }
    return member;
  }

  private requireOwner(principal: string, id: string): SpaceMember {
    const member = this.member(principal, id);
    if (member.role !== "owner") {
      throw new PacHttpError(403, "forbidden", "Only the space owner can manage members.");
    }
    return member;
  }

  private touch(id: string): void {
    this.db.run("UPDATE spaces SET updated_at = ? WHERE id = ?", nowIso(), id);
  }
}
