/**
 * 09 · Skill store seam: the memory service only talks to this interface. FileSkillStore
 * (fileStore.ts) is the implementation; skills used to live in OpenViking.
 */

import type { SkillUpdateReview } from "@t3tools/pac-contracts";

export interface SkillListResult {
  skills?: {
    name: string;
    root_uri?: string;
    uri?: string;
    description?: string;
    abstract?: string;
    /** The https Git address the skill was cloned from. */
    git?: string;
  }[];
}

export interface SkillAddInput {
  data: unknown;
  target_uri?: string;
  wait?: boolean;
  /** The name of a Git skill is known only after the clone. Check disabled records then. */
  isReserved?: (name: string) => boolean;
}

export interface SkillStore {
  health(): {
    check(force?: boolean): Promise<{ healthy: boolean; error?: string }>;
    last(): boolean | undefined;
    markDown(error: unknown): void;
  };
  listSkills(): Promise<SkillListResult>;
  putSkill(
    name: string,
    input: { data: unknown; target_uri?: string; wait?: boolean },
  ): Promise<{ name?: string; uri?: string }>;
  addSkill(input: SkillAddInput): Promise<{ name?: string; uri?: string }>;
  deleteSkill(name: string, targetUri?: string): Promise<unknown>;
  /**
   * 技能开关: moves a skill's whole folder out of the agents' reach (false: no such folder) and
   * back. A store without these keeps only the SKILL.md the memory service saved.
   */
  parkSkill?(name: string, targetUri?: string): Promise<boolean>;
  /** Source of a disabled skill, when the store retained its original folder. */
  parkedGit?(name: string, targetUri?: string): string | undefined;
  restoreSkill?(
    name: string,
    targetUri?: string,
  ): Promise<{ name?: string; uri?: string } | undefined>;
  dropParkedSkill?(name: string, targetUri?: string): Promise<void>;
  /**
   * Fetches a Git-installed skill again from its address. It is installed only when `confirm` is
   * the version of what was fetched; otherwise the result carries a `review` of the changes.
   */
  updateSkill?(
    name: string,
    targetUri?: string,
    confirm?: string,
  ): Promise<{ name?: string; uri?: string; review?: SkillUpdateReview }>;
  read(uri: string): Promise<string>;
}
