export interface HostRuntimeInfo {
  shellVersion: string;
  platform: "darwin" | "win32" | "linux";
  arch: string;
  isPackaged: boolean;
  electronVersion?: string;
  chromeVersion?: string;
  nodeVersion?: string;
}

type MenuListener = (action: "new-project" | "open-settings" | "reload-app") => void;

export interface DesktopHostV1 {
  info: () => Promise<HostRuntimeInfo>;
  subscribe: (capability: "window", event: "menuAction", callback: MenuListener) => () => void;
}
