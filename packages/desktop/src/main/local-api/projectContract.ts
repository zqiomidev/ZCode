export type DesktopLocalApiPrimaryRootStatus = "available" | "missing" | "unavailable";

export interface DesktopLocalApiProjectRoot {
  rootPath: string;
  isPrimary: boolean;
  position: number;
}

export interface DesktopLocalApiProjectInfo {
  projectId: string;
  name: string;
  hostId: string;
  pinned: boolean;
  /** 主目录；没有 root 的空项目为 null。可直接作为 workspacePath 创建会话或定时任务。 */
  workspacePath: string | null;
  primaryRootStatus?: DesktopLocalApiPrimaryRootStatus;
  roots: DesktopLocalApiProjectRoot[];
}

/**
 * 项目目录能力：只读暴露本机未删除项目及其目录，供外部客户端按项目准确派发任务。
 * 项目归属仍由既有 ProjectService 唯一拥有，本接口不提供项目写入或任务移动。
 */
export interface DesktopLocalApiProjectBackend {
  listProjects(): Promise<DesktopLocalApiProjectInfo[]>;
}
