import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { tempDirectory } from "../../../scripts/lib/temp-directory.ts";
import { createGateway } from "./app.ts";

it("does not serve public source maps from any configured asset source", async () => {
  using temp = tempDirectory("od-gateway-public-maps-");
  const shell = join(temp.path, "shell");
  const store = join(temp.path, "store");
  const version = "a".repeat(64);
  const local = "/assets/bundle-12345678.js.map";
  const uppercase = "/assets/styles-87654321.css.MAP";
  const remote = `/__od/motion/${version}/nested/App.js.map`;
  for (const path of [
    join(shell, local),
    join(shell, uppercase),
    join(shell, "public/standalone.map"),
    join(store, "releases", version, "files/nested/App.js.map"),
  ]) {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, "synthetic fixture");
  }
  symlinkSync(join(shell, local), join(shell, "assets/alias.js"));
  symlinkSync(join(shell, local), join(shell, "index.html"));
  const assetArchive = vi.fn<() => Promise<Response>>(() =>
    Promise.resolve(new Response("archive fixture")),
  );
  const app = createGateway({
    registry: { products: [] },
    shellDir: shell,
    motionStore: store,
    assetArchive,
  });
  for (const path of [
    local,
    uppercase,
    remote,
    "/public/standalone.map",
    "/assets/alias.js",
    "/",
    "/assets/archived-12345678.js.map",
  ]) {
    for (const method of ["GET", "HEAD"]) {
      const response = await app.request(path, { method });
      expect(response.status, `${method} ${path}`).toBe(404);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.text()).not.toContain("fixture");
    }
  }
  expect(assetArchive).not.toHaveBeenCalled();
});
