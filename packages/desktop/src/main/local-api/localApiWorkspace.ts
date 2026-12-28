import {
  buildRemoteHostWorkspaceIdentity,
  parseRemoteWorkspaceIdentity,
  remoteHostIdFromWorkspaceIdentity,
} from "@zcode/shared";
import type {
  IServiceAccessor,
  RemoteProjectDirectory,
  VirtualProject as ServiceVirtualProject,
} from "@zcode/services";
import { normalize } from "node:path";
import type { ResolvedLocalApiWorkspaceTarget } from "./contract.js";
import { LocalApiError } from "./localApiError.js";

export interface LocalApiProjectRecord {
  project: ServiceVirtualProject;
  connectionStatus?: "online" | "connecting" | "offline";
}

function samePath(left: string, right: string): boolean {
  const a = normalize(left);
  const b = normalize(right);
  // Windows 路径大小写不敏感；保留项目 root 中保存的规范写法，避免同一项目分裂成多个 workspace key。
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** 本地路径规范化；Windows 只规范化盘符/UNC 绝对路径，避免把非本机路径误当成本地目录。 */
export function normalizeLocalWorkspacePath(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return trimmed;
  if (process.platform === "win32") {
    const isWindowsAbsolute = /^[a-zA-Z]:[\\/]/.test(trimmed) || trimmed.startsWith("\\\\");
    if (!isWindowsAbsolute) return trimmed;
  }
  return normalize(trimmed);
}

/** 远程 POSIX 路径规范化；大小写保持敏感，反斜杠按分隔符归一。 */
export function normalizeRemoteWorkspacePath(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return trimmed;
  const normalized = trimmed.replace(/\\/g, "/").replace(/\/+/g, "/");
  return normalized.length > 1 ? normalized.replace(/\/+$/, "") : normalized;
}

function sameRemotePath(left: string, right: string): boolean {
  return normalizeRemoteWorkspacePath(left) === normalizeRemoteWorkspacePath(right);
}

function isRemoteHostId(hostId: string): boolean {
  return hostId !== "local";
}

function remoteIdentityForRoot(hostId: string, rootPath: string): string {
  try {
    return buildRemoteHostWorkspaceIdentity(hostId, rootPath);
  } catch {
    throw new LocalApiError(400, "invalid_request", '"workspaceIdentity" is invalid.');
  }
}

function remoteRootIdentity(project: ServiceVirtualProject, rootPath: string): string | undefined {
  return isRemoteHostId(project.hostId)
    ? remoteIdentityForRoot(project.hostId, rootPath)
    : undefined;
}

export function workspaceIdentityForProjectRoot(
  project: ServiceVirtualProject,
  rootPath: string,
): string | undefined {
  try {
    return remoteRootIdentity(project, rootPath);
  } catch {
    return undefined;
  }
}

function projectKey(project: Pick<ServiceVirtualProject, "hostId" | "id">): string {
  return `${project.hostId}\u0000${project.id}`;
}

function cachedRemoteProject(
  entry: RemoteProjectDirectory["entries"][number],
): ServiceVirtualProject {
  return {
    id: entry.projectId!,
    hostId: entry.hostId,
    name: entry.name,
    nameOverridden: false,
    roots: entry.roots,
    position: entry.initialPosition ?? 0,
    pinned: false,
    deleted: entry.deleted === true,
    createdAt: 0,
    updatedAt: 0,
  };
}

function matchEntryProject(
  entry: RemoteProjectDirectory["entries"][number],
  candidates: ServiceVirtualProject[],
): ServiceVirtualProject | undefined {
  if (entry.projectId) {
    const exact = candidates.find((project) => project.id === entry.projectId && !project.deleted);
    if (exact) return exact;
  }
  if (entry.projectId === null && entry.legacyWorkspace) {
    const legacyPath = entry.legacyWorkspace.workspacePath;
    const matches = candidates.filter(
      (project) =>
        !project.deleted && project.roots.some((root) => sameRemotePath(root.rootPath, legacyPath)),
    );
    if (matches.length === 1) return matches[0];
  }
  return undefined;
}

/**
 * 本地 API 的只读项目目录：本机项目 + 远端项目目录入口。
 * 在线远端使用远端项目服务实时快照；离线或读取失败时回退目录缓存，避免丢失项目发现能力。
 */
export async function readLocalApiProjects(
  services: IServiceAccessor,
): Promise<LocalApiProjectRecord[]> {
  const projectService = services.projectService;
  if (!projectService) return [];

  const localProjects = (await projectService.readProjects()).filter((project) => !project.deleted);
  const records = new Map<string, LocalApiProjectRecord>();
  for (const project of localProjects) {
    records.set(projectKey(project), { project });
  }

  const remoteProjectService = services.remoteProjectService;
  if (!remoteProjectService) return [...records.values()];

  let directory: RemoteProjectDirectory = { hosts: [], entries: [] };
  try {
    directory = await remoteProjectService.readDirectory();
  } catch {
    return [...records.values()];
  }
  if (directory.hosts.length === 0 && directory.entries.length === 0) {
    return [...records.values()];
  }

  const hostById = new Map(directory.hosts.map((host) => [host.id, host]));
  const hostResults = await Promise.all(
    directory.hosts.map(async (host) => {
      try {
        return {
          host,
          projects: (await projectService.readProjects({ hostId: host.id })).filter(
            (project) => !project.deleted,
          ),
        };
      } catch {
        return { host, projects: [] as ServiceVirtualProject[] };
      }
    }),
  );
  const projectsByHost = new Map<string, ServiceVirtualProject[]>();
  for (const result of hostResults) {
    projectsByHost.set(result.host.id, result.projects);
  }

  for (const entry of directory.entries) {
    if (entry.deleted) continue;
    const host = hostById.get(entry.hostId);
    if (!host) continue;
    const candidates = projectsByHost.get(entry.hostId) ?? [];
    const resolved = matchEntryProject(entry, candidates);
    if (resolved) {
      records.set(projectKey(resolved), {
        project: resolved,
        connectionStatus: host.connectionStatus ?? "online",
      });
      continue;
    }
    if (entry.projectId === null) continue;
    const cached = cachedRemoteProject(entry);
    records.set(projectKey(cached), {
      project: cached,
      connectionStatus: host.connectionStatus ?? "offline",
    });
  }

  return [...records.values()];
}

function requireProject(
  records: LocalApiProjectRecord[],
  projectId: string,
): LocalApiProjectRecord {
  const record = records.find((item) => item.project.id === projectId);
  if (!record) {
    throw new LocalApiError(404, "project_not_found", `Project not found: ${projectId}`);
  }
  return record;
}

function primaryRoot(
  project: ServiceVirtualProject,
): ServiceVirtualProject["roots"][number] | undefined {
  return project.roots.find((root) => root.isPrimary) ?? project.roots[0];
}

function assertRemoteAllowed(hostId: string, allowRemote: boolean): void {
  if (!allowRemote && isRemoteHostId(hostId)) {
    throw new LocalApiError(
      400,
      "remote_workspace_unsupported",
      "Remote workspaces are not supported by this endpoint.",
    );
  }
}

function resolveProjectRoot(
  project: ServiceVirtualProject,
  workspacePath: string,
  remote: boolean,
): ServiceVirtualProject["roots"][number] {
  const match = remote ? sameRemotePath : samePath;
  const normalized = remote
    ? normalizeRemoteWorkspacePath(workspacePath)
    : normalizeLocalWorkspacePath(workspacePath);
  const root = project.roots.find((item) => match(item.rootPath, normalized));
  if (!root) {
    throw new LocalApiError(
      400,
      "project_root_mismatch",
      `Workspace does not belong to project: ${project.id}`,
    );
  }
  return root;
}

export async function resolveLocalApiWorkspaceTarget(
  services: IServiceAccessor,
  input: { workspacePath?: string; workspaceIdentity?: string; projectId?: string },
  options: { allowRemote?: boolean } = {},
): Promise<ResolvedLocalApiWorkspaceTarget> {
  const allowRemote = options.allowRemote ?? true;
  const identity = input.workspaceIdentity?.trim() || undefined;
  const projectId = input.projectId?.trim() || undefined;
  const workspacePathInput =
    input.workspacePath === undefined ? undefined : input.workspacePath.trim();
  if (workspacePathInput !== undefined && !workspacePathInput) {
    throw new LocalApiError(400, "invalid_request", '"workspacePath" is required.');
  }

  let parsedRemoteIdentity: ReturnType<typeof parseRemoteWorkspaceIdentity> = null;
  if (identity?.startsWith("remote:")) {
    parsedRemoteIdentity = parseRemoteWorkspaceIdentity(identity);
    if (!parsedRemoteIdentity) {
      throw new LocalApiError(400, "invalid_request", '"workspaceIdentity" is invalid.');
    }
  }

  const records = await readLocalApiProjects(services);
  const projectRecord = projectId ? requireProject(records, projectId) : undefined;
  const project = projectRecord?.project;

  if (parsedRemoteIdentity && identity) {
    const hostId = remoteHostIdFromWorkspaceIdentity(identity);
    if (!hostId) {
      throw new LocalApiError(400, "invalid_request", '"workspaceIdentity" is invalid.');
    }
    if (workspacePathInput !== undefined) {
      const normalizedPath = normalizeRemoteWorkspacePath(workspacePathInput);
      if (normalizedPath !== parsedRemoteIdentity.workspacePath) {
        throw new LocalApiError(
          400,
          "project_root_mismatch",
          '"workspacePath" does not match "workspaceIdentity".',
        );
      }
    }
    if (project) {
      if (project.hostId !== hostId) {
        throw new LocalApiError(
          400,
          "project_root_mismatch",
          `Workspace does not belong to project: ${project.id}`,
        );
      }
      const root = resolveProjectRoot(project, parsedRemoteIdentity.workspacePath, true);
      assertRemoteAllowed(project.hostId, allowRemote);
      return {
        workspacePath: root.rootPath,
        workspaceIdentity: remoteIdentityForRoot(project.hostId, root.rootPath),
        projectId: project.id,
        hostId: project.hostId,
      };
    }
    const matches = records.flatMap((record) =>
      isRemoteHostId(record.project.hostId) && record.project.hostId === hostId
        ? record.project.roots
            .filter((root) => sameRemotePath(root.rootPath, parsedRemoteIdentity.workspacePath))
            .map((root) => ({ record, root }))
        : [],
    );
    if (matches.length > 0) {
      const preferred = matches.find((item) => item.root.isPrimary) ?? matches[0]!;
      assertRemoteAllowed(preferred.record.project.hostId, allowRemote);
      return {
        workspacePath: preferred.root.rootPath,
        workspaceIdentity: remoteIdentityForRoot(
          preferred.record.project.hostId,
          preferred.root.rootPath,
        ),
        projectId: preferred.record.project.id,
        hostId: preferred.record.project.hostId,
      };
    }
    assertRemoteAllowed(hostId, allowRemote);
    return {
      workspacePath: parsedRemoteIdentity.workspacePath,
      workspaceIdentity: remoteIdentityForRoot(hostId, parsedRemoteIdentity.workspacePath),
      hostId,
    };
  }

  if (identity && project && isRemoteHostId(project.hostId)) {
    throw new LocalApiError(
      400,
      "project_root_mismatch",
      `Workspace does not belong to project: ${project.id}`,
    );
  }

  if (workspacePathInput !== undefined) {
    if (project) {
      const remote = isRemoteHostId(project.hostId);
      const root = resolveProjectRoot(project, workspacePathInput, remote);
      assertRemoteAllowed(project.hostId, allowRemote);
      return {
        workspacePath: root.rootPath,
        ...(remote
          ? { workspaceIdentity: remoteIdentityForRoot(project.hostId, root.rootPath) }
          : identity
            ? { workspaceIdentity: identity }
            : {}),
        projectId: project.id,
        hostId: project.hostId,
      };
    }

    const localNormalized = normalizeLocalWorkspacePath(workspacePathInput);
    if (!localNormalized) {
      throw new LocalApiError(400, "invalid_request", '"workspacePath" is required.');
    }
    const localMatches = records.flatMap((record) =>
      record.project.hostId === "local"
        ? record.project.roots
            .filter((root) => samePath(root.rootPath, localNormalized))
            .map((root) => ({ record, root }))
        : [],
    );
    if (localMatches.length > 0) {
      const preferred = localMatches.find((item) => item.root.isPrimary) ?? localMatches[0]!;
      return {
        workspacePath: preferred.root.rootPath,
        ...(identity ? { workspaceIdentity: identity } : {}),
        projectId: preferred.record.project.id,
        hostId: "local",
      };
    }

    const remoteNormalized = normalizeRemoteWorkspacePath(workspacePathInput);
    const remoteMatches = records.flatMap((record) =>
      isRemoteHostId(record.project.hostId)
        ? record.project.roots
            .filter((root) => sameRemotePath(root.rootPath, remoteNormalized))
            .map((root) => ({ record, root }))
        : [],
    );
    if (remoteMatches.length > 0) {
      if (identity) {
        throw new LocalApiError(
          400,
          "project_root_mismatch",
          '"workspaceIdentity" does not match the remote workspace.',
        );
      }
      const hostIds = new Set(remoteMatches.map((item) => item.record.project.hostId));
      if (hostIds.size > 1) {
        throw new LocalApiError(
          400,
          "invalid_request",
          "Workspace path matches multiple remote hosts; specify projectId or workspaceIdentity.",
        );
      }
      const preferred = remoteMatches.find((item) => item.root.isPrimary) ?? remoteMatches[0]!;
      assertRemoteAllowed(preferred.record.project.hostId, allowRemote);
      return {
        workspacePath: preferred.root.rootPath,
        workspaceIdentity: remoteIdentityForRoot(
          preferred.record.project.hostId,
          preferred.root.rootPath,
        ),
        projectId: preferred.record.project.id,
        hostId: preferred.record.project.hostId,
      };
    }

    return {
      workspacePath: localNormalized,
      ...(identity ? { workspaceIdentity: identity } : {}),
      hostId: "local",
    };
  }

  if (project) {
    const root = primaryRoot(project);
    if (!root) {
      throw new LocalApiError(
        400,
        "project_workspace_missing",
        `Project has no workspace root: ${project.id}`,
      );
    }
    const remote = isRemoteHostId(project.hostId);
    assertRemoteAllowed(project.hostId, allowRemote);
    return {
      workspacePath: root.rootPath,
      ...(remote
        ? { workspaceIdentity: remoteIdentityForRoot(project.hostId, root.rootPath) }
        : identity
          ? { workspaceIdentity: identity }
          : {}),
      projectId: project.id,
      hostId: project.hostId,
    };
  }

  throw new LocalApiError(400, "invalid_request", '"workspacePath" or "projectId" is required.');
}

export async function readTaskProjectIds(services: IServiceAccessor): Promise<Map<string, string>> {
  const projectService = services.projectService;
  if (!projectService?.readTree) return new Map();
  try {
    const tree = await projectService.readTree();
    const map = new Map<string, string>();
    for (const task of tree.tasks) {
      if (task.projectId) map.set(task.taskId, task.projectId);
    }
    return map;
  } catch {
    return new Map();
  }
}
