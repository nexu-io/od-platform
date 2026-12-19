#!/usr/bin/env bash
set -euo pipefail
image=${1:?expected a local image}
shell=${2:?expected a new shell directory}
container=$(docker create --network none "$image")
trap 'docker stop --timeout 2 "$container" >/dev/null; docker rm "$container" >/dev/null' EXIT
docker start "$container" >/dev/null
docker cp "$container:/app/shell" "$shell"
docker cp "$container:/app/release-manifest.json" "$shell/"
node "$(dirname "$0")/check-design-shell.ts" "$shell"
docker exec -i "$container" node --input-type=module - <<'NODE'
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
const read = name => JSON.parse(readFileSync(name, "utf8"));
const host = read("shell/.od-motion-host.json");
const { assets } = read("release-manifest.json");
const { preload } = read("shell/.od-startup.json").motion;
if (!Array.isArray(preload) || !preload.length) throw new Error("Missing bundled Motion entry");
const origin = "http://127.0.0.1:8787";
const get = path => fetch(origin + path, { redirect: "error", signal: AbortSignal.timeout(5000) });
if (!(await get("/healthz")).ok) throw new Error("Gateway failed its health check");
for (const path of [...Object.keys(host.files), ...preload]) {
  const response = await get(path);
  const sha = createHash("sha256").update(Buffer.from(await response.arrayBuffer())).digest("hex");
  if (!response.ok || sha !== assets[path.slice(1)]) throw new Error("Invalid served asset: " + path);
}
console.log("Verified shared host files and bundled Motion entries over HTTP", Object.keys(host.files).length, preload.length);
NODE
