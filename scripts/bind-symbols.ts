import { bindSymbols } from "./lib/symbol-manifest.ts";

const [stage, publicDir, digest, snapshotId] = process.argv.slice(2);
if (!stage || !publicDir || !digest)
  throw new Error("Usage: bind-symbols.ts <private-stage> <public-dir> <digest> [snapshot-id]");
bindSymbols(stage, publicDir, digest, snapshotId);
