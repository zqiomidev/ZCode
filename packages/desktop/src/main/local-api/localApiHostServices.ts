import type { MessagePortMain } from "electron";
import type { MessagePortLike, MessagePortPayload } from "@zcode/rpc";
import { ChannelClient, MessagePortProtocol } from "@zcode/rpc";
import { RemoteServiceAccess } from "@zcode/client";
import type { IServiceAccessor } from "@zcode/services";
import type {
  DesktopLocalApiHostServicesContext,
  WithDesktopLocalApiHostServices,
} from "./localApiBackend.js";

export interface DesktopLocalApiHostPortLease {
  port: MessagePortMain;
  dispose(): void;
}

function wrapElectronPort(port: MessagePortMain): MessagePortLike {
  return {
    addEventListener(_type: "message", listener: (e: { data: MessagePortPayload }) => void) {
      port.on("message", listener);
    },
    removeEventListener(_type: "message", listener: (e: { data: MessagePortPayload }) => void) {
      port.off("message", listener);
    },
    postMessage(data: MessagePortPayload) {
      port.postMessage(data);
    },
    start() {
      port.start();
    },
    close() {
      port.close();
    },
  };
}

/**
 * 每次调用临时建立窗口 Host attachment，调用结束立即释放；会话状态始终由 Host 拥有。
 * 无 workspaceIdentity 时使用 local scope；远程 identity 由 Main 解析到当前窗口已连接的 remote logical session。
 */
export function createDesktopLocalApiHostServices(options: {
  acquirePort: (
    context?: DesktopLocalApiHostServicesContext,
  ) => Promise<DesktopLocalApiHostPortLease>;
}): WithDesktopLocalApiHostServices {
  return async function withServices(work, context) {
    const lease = await options.acquirePort(context);
    const protocol = new MessagePortProtocol(wrapElectronPort(lease.port));
    const client = new ChannelClient(protocol);
    const services = new RemoteServiceAccess(client);
    try {
      return await work(services);
    } finally {
      client.dispose();
      protocol.disconnect();
      lease.dispose();
    }
  };
}
