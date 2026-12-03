/**
 * SDK that product apps use to talk to the shell.
 *
 * B0 placeholder. B1/B2 add the capability accessors (session, billing,
 * tracking, i18n, storage, projects, chrome) on top of the contract package.
 * Product code must go through this package instead of importing shell source.
 */
import { parseCapabilityId, type CapabilityId } from "@open-design/contracts";

export type { CapabilityId, ProductManifest } from "@open-design/contracts";

/** Capabilities the shell can satisfy, keyed by name with the highest major version offered. */
export type OfferedCapabilities = ReadonlyMap<string, number>;

/** Returns the required capabilities the shell cannot satisfy; empty means the product can mount. */
export function missingCapabilities(
  required: readonly CapabilityId[],
  offered: OfferedCapabilities,
): CapabilityId[] {
  return required.filter((id) => {
    const parsed = parseCapabilityId(id);
    if (!parsed) return true;
    return offered.get(parsed.name) !== parsed.major;
  });
}
