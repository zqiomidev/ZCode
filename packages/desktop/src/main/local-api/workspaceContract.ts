export interface LocalApiWorkspaceTarget {
  workspacePath?: string;
  workspaceIdentity?: string;
  projectId?: string;
}

export interface ResolvedLocalApiWorkspaceTarget {
  workspacePath: string;
  workspaceIdentity?: string;
  projectId?: string;
  /** Host identity：本机为 `local`，远程为已登记的 remote hostId。 */
  hostId: string;
}
