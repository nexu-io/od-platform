/**
 * Capability negotiation: may this host load this product? A pure function of the
 * manifest, the host's capability list and the highest `specVersion` the host accepts.
 *
 * Follows the "when capabilities do not match" table of the architecture plan:
 *
 * | Case                                                   | Result                                   |
 * | ------------------------------------------------------ | ---------------------------------------- |
 * | Required capability missing or at another major        | not loaded; listed in `missingRequired`  |
 * | Optional capability missing                            | loaded; listed in `missingOptional`      |
 * | Host offers capabilities the product did not declare   | ignored; listed in `ignoredHostCapabilities` |
 * | Manifest has fields or entry points the host does not know | ignored; listed in `ignoredFields`   |
 * | Manifest `specVersion` above the host's                | not loaded; keep the last usable version |
 * | Unknown capability or method invoked at runtime        | `UNSUPPORTED` from the bridge (not here) |
 *
 * The mount entry is the exception to the fourth row: it is how the product is shown at all,
 * so an `od.app.mount.version` outside `MOUNT_ENTRY_VERSIONS` means the product is not loaded
 * (`unsupported-mount-version`). Other entry points the host does not know, such as future
 * Super Agent modes, are unknown fields and ignored.
 */
import type { HostCapabilityDescriptor } from "./bridge.ts";
import { toCapabilityId, type CapabilityId } from "./capability-id.ts";
import {
  compareSpecVersions,
  unknownManifestFields,
  validateManifest,
  type ManifestProblem,
  type ProductManifest,
} from "./manifest.ts";
import { MOUNT_ENTRY_VERSIONS } from "./mount.ts";

export interface HostOffer {
  /** Highest manifest `specVersion` the host accepts. Lower versions are always accepted. */
  specVersion: string;
  capabilities: readonly HostCapabilityDescriptor[];
}

export type NegotiationOutcome =
  | "load"
  | "invalid-manifest"
  | "unsupported-spec-version"
  | "unsupported-mount-version"
  | "missing-required-capabilities";

export interface NegotiationResult {
  load: boolean;
  outcome: NegotiationOutcome;
  /** Required capabilities the host does not offer at that major (or offers as unavailable). */
  missingRequired: CapabilityId[];
  /** Optional capabilities the host does not offer; the product hides those features. */
  missingOptional: CapabilityId[];
  /** Declared capabilities the host offers with status `degraded`. */
  degraded: CapabilityId[];
  /**
   * Manifest fields the contract does not define, including entry points this host does not
   * know (`author`, `od.superAgentModes`); they are ignored.
   */
  ignoredFields: string[];
  /** Capabilities the host offers that the product did not declare; they are ignored. */
  ignoredHostCapabilities: CapabilityId[];
  /** Validation problems; non-empty exactly when `outcome` is `invalid-manifest`. */
  problems: ManifestProblem[];
  /**
   * The manifest's `od.app.mount.version`, set exactly when `outcome` is
   * `unsupported-mount-version`: this host does not implement that mount entry version.
   */
  unsupportedMountVersion?: string;
}

export function negotiate(manifest: unknown, host: HostOffer): NegotiationResult {
  const result: NegotiationResult = {
    load: false,
    outcome: "invalid-manifest",
    missingRequired: [],
    missingOptional: [],
    degraded: [],
    ignoredFields: unknownManifestFields(manifest),
    ignoredHostCapabilities: [],
    problems: validateManifest(manifest),
  };
  if (result.problems.length > 0) return result;
  const valid = manifest as ProductManifest;

  // NaN (a malformed host version) also refuses the manifest.
  if (!(compareSpecVersions(valid.specVersion, host.specVersion) <= 0)) {
    result.outcome = "unsupported-spec-version";
    return result;
  }

  const mount = valid.od.app?.mount;
  if (mount && !MOUNT_ENTRY_VERSIONS.includes(mount.version)) {
    result.outcome = "unsupported-mount-version";
    result.unsupportedMountVersion = mount.version;
    return result;
  }

  const offered = new Map<CapabilityId, HostCapabilityDescriptor>();
  for (const descriptor of host.capabilities) {
    const id = toCapabilityId(descriptor.name, descriptor.version);
    if (id && descriptor.status !== "unavailable") offered.set(id, descriptor);
  }
  const required = valid.od.capabilities;
  const optional = (valid.od.optionalCapabilities ?? []).filter((id) => !required.includes(id));
  const declared = new Set<CapabilityId>([...required, ...optional]);

  result.missingRequired = required.filter((id) => !offered.has(id));
  result.missingOptional = optional.filter((id) => !offered.has(id));
  result.degraded = [...declared].filter((id) => offered.get(id)?.status === "degraded");
  result.ignoredHostCapabilities = [...offered.keys()].filter((id) => !declared.has(id));

  result.load = result.missingRequired.length === 0;
  result.outcome = result.load ? "load" : "missing-required-capabilities";
  return result;
}
