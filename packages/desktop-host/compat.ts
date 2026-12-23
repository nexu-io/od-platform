import type { UniversalHostBridge } from "../contracts/src/desktop-contract.fixture.ts";
import type { DesktopHostV1, HostRuntimeInfo } from "./src/index.ts";

type MotionInfo = Awaited<ReturnType<UniversalHostBridge["info"]>>;
type TvInfo = {
  platform: "darwin" | "win32" | "linux";
  arch: string;
  appVersion: string;
  electronVersion: string;
  chromeVersion: string;
  nodeVersion: string;
  isPackaged: boolean;
};

type TvProjection = Omit<TvInfo, "appVersion"> & { shellVersion: TvInfo["appVersion"] };
type MotionProjection = Pick<MotionInfo, keyof TvProjection>;
type Assert<T extends true> = T;
type BothWays<A, B> = [A, B] extends [B, A] ? true : false;

type MenuSample = { capability: "window"; event: "menuAction"; payload: "open-settings" };
type MenuArgs = Parameters<DesktopHostV1["subscribe"]>;
type TvAction = "new-project" | "link-folder" | "open-settings" | "reload-app";
type MotionAction =
  | "open-settings"
  | "open-about"
  | "open-help"
  | "check-updates"
  | "export-logs"
  | "report-issue"
  | "join-community-feishu"
  | "join-community-discord"
  | "new-project"
  | "open-mcp-connect"
  | "open-agent-runtimes"
  | "reload-app";
type SharedAction = Extract<TvAction, MotionAction>;

export type Compatibility = [
  Assert<BothWays<DesktopHostV1["info"], () => Promise<MotionProjection>>>,
  Assert<BothWays<keyof HostRuntimeInfo, keyof TvProjection>>,
  Assert<BothWays<Required<HostRuntimeInfo>, TvProjection>>,
  Assert<BothWays<[MenuArgs[0], MenuArgs[1]], [MenuSample["capability"], MenuSample["event"]]>>,
  Assert<BothWays<MenuArgs[2], (action: SharedAction) => void>>,
  Assert<MenuSample["payload"] extends SharedAction ? true : false>,
  Assert<
    BothWays<ReturnType<DesktopHostV1["subscribe"]>, ReturnType<UniversalHostBridge["subscribe"]>>
  >,
];
