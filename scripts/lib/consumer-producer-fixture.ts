import { createHash } from "node:crypto";
import { json, sha256 } from "./contract-index.ts";

type Identity = { version: string; integrity: string; tarballSha256: string };

export function releaseEvidenceFixture(
  identity: Identity,
  packageJson: Record<string, unknown> = {
    name: "@opendesignai/contracts",
    version: identity.version,
    exports: {},
  },
  files: Record<string, string> = { "dist/index.d.ts": "a".repeat(64), LICENSE: "a".repeat(64) },
) {
  const name = "@opendesignai/contracts";
  const sdk = "@opendesignai/shell-sdk";
  const { version } = identity;
  const hash = "a".repeat(64);
  const commit = "b".repeat(40);
  const identities = {
    [name]: identity,
    [sdk]: {
      ...identity,
      integrity: `sha512-${createHash("sha512").update("fixture-sdk").digest("base64")}`,
      tarballSha256: "d".repeat(64),
    },
  };
  const entries = Object.entries(identities).map(([pkg, details]) => {
    const basename = pkg.split("/").at(-1);
    const dependencies = pkg === sdk ? { [name]: version } : {};
    const producer = {
      version,
      manifest: `packages/${basename}/package.json`,
      exports: packageJson.exports,
      dependencies,
      sources: {},
      apiSnapshots: {},
      schemas: {},
    };
    const api = { "dist/index.d.ts": files["dist/index.d.ts"] };
    const manifest = {
      version,
      packageJson: pkg === name ? packageJson : { ...packageJson, name: pkg, dependencies },
      apiSnapshots: {},
      api,
      files,
    };
    return {
      pkg,
      producer,
      manifest,
      release: { ...manifest, ...details, tarball: `${basename}.tgz` },
    };
  });
  const source = {
    schema: 1,
    schemaSha256: hash,
    producers: Object.fromEntries(entries.map(({ pkg, producer }) => [pkg, producer])),
  };
  const manifest = {
    schema: 1,
    commit,
    sourceIndexSha256: sha256(json(source)),
    packages: Object.fromEntries(entries.map(({ pkg, manifest: entry }) => [pkg, entry])),
  };
  const index = {
    ...manifest,
    releaseManifestSha256: sha256(json(manifest)),
    sourceIndex: source,
    packages: Object.fromEntries(entries.map(({ pkg, release }) => [pkg, release])),
  };
  const origin = {
    commit,
    sourceIndexSha256: manifest.sourceIndexSha256,
    releaseManifestSha256: index.releaseManifestSha256,
    releaseIndexSha256: sha256(json(index)),
  };
  return { index, origin, identities };
}
