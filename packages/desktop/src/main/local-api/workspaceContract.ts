export interface LocalApiWorkspaceTarget {
  workspacePath?: string;
  workspaceIdentity?: string;
  projectId?: string;
}

export interface ResolvedLocalApiWorkspaceTarget {
  workspacePath: string;
  workspaceIdentity?: string;
  projectId?: string;
}
