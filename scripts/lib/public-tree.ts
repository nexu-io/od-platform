import { readdirSync } from "node:fs";
import { join } from "node:path";
import { SOURCE_MAP_PATH } from "../../registry/source-maps.ts";

export function assertPublicTree(root: string): void {
  for (const entry of readdirSync(root, { withFileTypes: true, recursive: true })) {
    const path = join(entry.parentPath, entry.name);
    if (SOURCE_MAP_PATH.test(entry.name)) {
      throw new Error(`Source map in public artifact: ${path}`);
    }
    if (entry.isSymbolicLink()) throw new Error(`Symbolic link in public artifact: ${path}`);
  }
}
