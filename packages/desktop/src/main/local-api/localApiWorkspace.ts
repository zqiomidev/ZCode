import { isRemoteWorkspaceIdentity } from "@zcode/shared";
import type { IServiceAccessor, VirtualProject as ServiceVirtualProject } from "@zcode/services";
import { normalize } from "node:path";
import type { ResolvedLocalApiWorkspaceTarget } from "./contract.js";
import { LocalApiError } from "./localApiError.js";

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

function activeProjects(services: IServiceAccessor): Promise<ServiceVirtualProject[]> {
  const projectService = services.projectService;
  if (!projectService) return Promise.resolve([]);
  return projectService
    .readProjects()
    .then((projects) => projects.filter((project) => !project.deleted));
}

function requireProject(
  projects: ServiceVirtualProject[],
  projectId: string,
): ServiceVirtualProject {
  const project = projects.find((item) => item.id === projectId);
  if (!project) {
    throw new LocalApiError(404, "project_not_found", `Project not found: ${projectId}`);
  }
  return project;
}

function primaryRoot(
  project: ServiceVirtualProject,
): ServiceVirtualProject["roots"][number] | undefined {
  return project.roots.find((root) => root.isPrimary) ?? project.roots[0];
}

export async function resolveLocalApiWorkspaceTarget(
  services: IServiceAccessor,
  input: { workspacePath?: string; workspaceIdentity?: string; projectId?: string },
): Promise<ResolvedLocalApiWorkspaceTarget> {
  const identity = input.workspaceIdentity?.trim() || undefined;
  if (identity && isRemoteWorkspaceIdentity(identity)) {
    throw new LocalApiError(
      400,
      "remote_workspace_unsupported",
      "Remote workspaces are not supported by the desktop local API.",
    );
  }
  const projectId = input.projectId?.trim() || undefined;
  const projects = await activeProjects(services);
  const project = projectId ? requireProject(projects, projectId) : undefined;
  if (project && project.hostId !== "local") {
    throw new LocalApiError(
      400,
      "remote_workspace_unsupported",
      "Remote workspaces are not supported by the desktop local API.",
    );
  }

  if (input.workspacePath !== undefined) {
    const normalized = normalizeLocalWorkspacePath(input.workspacePath);
    if (!normalized) {
      throw new LocalApiError(400, "invalid_request", '"workspacePath" is required.');
    }
    if (project) {
      const root = project.roots.find((item) => samePath(item.rootPath, normalized));
      if (!root) {
        throw new LocalApiError(
          400,
          "project_root_mismatch",
          `Workspace does not belong to project: ${project.id}`,
        );
      }
      return {
        workspacePath: root.rootPath,
        ...(identity ? { workspaceIdentity: identity } : {}),
        projectId: project.id,
      };
    }
    const matches = projects.flatMap((item) =>
      item.hostId === "local"
        ? item.roots
            .filter((root) => samePath(root.rootPath, normalized))
            .map((root) => ({ project: item, root }))
        : [],
    );
    if (matches.length > 0) {
      const preferred = matches.find((item) => item.root.isPrimary) ?? matches[0]!;
      return {
        workspacePath: preferred.root.rootPath,
        ...(identity ? { workspaceIdentity: identity } : {}),
        projectId: preferred.project.id,
      };
    }
    return {
      workspacePath: normalized,
      ...(identity ? { workspaceIdentity: identity } : {}),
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
    return {
      workspacePath: root.rootPath,
      ...(identity ? { workspaceIdentity: identity } : {}),
      projectId: project.id,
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
