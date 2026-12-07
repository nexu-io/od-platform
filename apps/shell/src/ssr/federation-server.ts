import { createInstance } from "@module-federation/runtime";
import { sharedReact } from "./federation-shared.ts";

let runtime: ReturnType<typeof createInstance> | undefined;

export function loadAlphaServer(entry: string, expose: string) {
  runtime ??= createInstance({
    name: "od_shell_server",
    remotes: [{ name: "od_alpha_server", entry, type: "commonjs-module" }],
    shared: sharedReact(),
  });
  return runtime.loadRemote(`od_alpha_server/${expose.slice(2)}`);
}
