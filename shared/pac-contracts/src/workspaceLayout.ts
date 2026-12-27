/**
 * How a person arranged one computer's workspaces: project order and groups, sessions filed under
 * another project, nesting made in Space. Kept on that computer so every device shows the same.
 */
export const WORKSPACE_LAYOUT = {
  /** GET ?user= -> WorkspaceLayoutState ; PUT ?user= WorkspaceLayoutUpdate -> WorkspaceLayoutState (409 when stale) */
  layout: "/pac/workspace-layout",
} as const;

export interface WorkspaceTreeLayout {
  /** Manual order of the project's Bots. */
  order: readonly string[];
  parents: Readonly<Record<string, string>>;
  owners: Readonly<Record<string, string>>;
}

export interface WorkspaceLayout {
  order: readonly string[];
  categories: readonly { id: string; name: string; keys: readonly string[] }[];
  assignments: Readonly<Record<string, string>>;
  /** By project id. */
  trees: Readonly<Record<string, WorkspaceTreeLayout>>;
}

export interface WorkspaceLayoutState {
  /** Changes on every write. Null until a device saves the first layout. */
  revision: string | null;
  layout: WorkspaceLayout | null;
}

export interface WorkspaceLayoutUpdate {
  /** The revision this layout was edited from. */
  baseRevision: string | null;
  layout: WorkspaceLayout;
}
