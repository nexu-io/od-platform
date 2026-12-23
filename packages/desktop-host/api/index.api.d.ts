interface Distribution {
  identity: {
    appId: string;
    productName: string;
  };
  activation: {
    primary: string;
  };
  bridge: {
    global: string;
  };
  build: {
    targets: readonly string[];
    artifactName: string;
    iconRef: string;
  };
}
interface HostRuntimeInfo {
  shellVersion: string;
  platform: "darwin" | "win32" | "linux";
  arch: string;
  isPackaged: boolean;
  electronVersion?: string;
  chromeVersion?: string;
  nodeVersion?: string;
}
type MenuListener = (action: "new-project" | "open-settings" | "reload-app") => void;
interface DesktopHostV1 {
  info: () => Promise<HostRuntimeInfo>;
  subscribe: (capability: "window", event: "menuAction", callback: MenuListener) => () => void;
}
export type { DesktopHostV1, Distribution, HostRuntimeInfo };
