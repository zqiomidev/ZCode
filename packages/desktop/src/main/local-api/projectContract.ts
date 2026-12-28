export type DesktopLocalApiPrimaryRootStatus = "available" | "missing" | "unavailable";
export type DesktopLocalApiProjectConnectionStatus = "online" | "connecting" | "offline";

export interface DesktopLocalApiProjectRoot {
  rootPath: string;
  isPrimary: boolean;
  position: number;
  /** 远程项目 root 的规范 workspace identity；本机项目省略。 */
  workspaceIdentity?: string;
}

export interface DesktopLocalApiProjectInfo {
  projectId: string;
  name: string;
  hostId: string;
  pinned: boolean;
  /** 主目录；没有 root 的空项目为 null。可直接作为 workspacePath 创建会话或定时任务。 */
  workspacePath: string | null;
  /** 远程项目主目录的规范 workspace identity；本机项目省略。 */
  workspaceIdentity?: string;
  /** 远程 Host 当前连接状态；本机项目省略。 */
  connectionStatus?: DesktopLocalApiProjectConnectionStatus;
  primaryRootStatus?: DesktopLocalApiPrimaryRootStatus;
  roots: DesktopLocalApiProjectRoot[];
}

/**
 * 项目目录能力：只读暴露本机与已登记远程未删除项目及其目录，供外部客户端按项目准确派发任务。
 * 项目归属仍由既有 ProjectService / RemoteProjectService 唯一拥有，本接口不提供项目写入或任务移动。
 */
export interface DesktopLocalApiProjectBackend {
  listProjects(): Promise<DesktopLocalApiProjectInfo[]>;
}
