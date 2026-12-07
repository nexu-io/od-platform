import { createInstance } from "@module-federation/runtime";
import { sharedReact } from "./federation-shared.ts";

let runtime: ReturnType<typeof createInstance> | undefined;

export function loadAlphaClient(entry: string, expose: string) {
  runtime ??= createInstance({
    name: "od_shell_client",
    remotes: [{ name: "od_alpha_client", entry }],
    shared: sharedReact(),
  });
  return runtime.loadRemote(`od_alpha_client/${expose.slice(2)}`);
}
