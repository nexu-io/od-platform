import { describe, expect, it } from "vitest";
import { type HostCapabilityDescriptor } from "./bridge.ts";
import { createHostBridge } from "./host-bridge.ts";
import { MOUNT_ENTRY_VERSIONS } from "./mount.ts";
import { negotiate, type HostOffer } from "./negotiate.ts";

const offered = (...ids: string[]): HostCapabilityDescriptor[] =>
  ids.map((id) => {
    const [name = "", major = ""] = id.split("@");
    return { name, version: `${major}.0.0`, status: "available" };
  });

const host = (...ids: string[]): HostOffer => ({ specVersion: "1", capabilities: offered(...ids) });

const manifest = (od: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  specVersion: "1",
  name: "motion",
  version: "0.1.0",
  od: { kind: "product", ...od },
  ...extra,
});

const app = (version: string) => ({ mount: { expose: "./App", version } });

// One test per row of the "when capabilities do not match" table (architecture plan 4.3).
describe("negotiate: the six cases", () => {
  it("1. a required capability is missing or offered at another major: not loaded", () => {
    const result = negotiate(
      manifest({ capabilities: ["session@1", "billing@2", "projects@1"] }),
      host("session@1", "billing@1"),
    );
    expect(result.load).toBe(false);
    expect(result.outcome).toBe("missing-required-capabilities");
    expect(result.missingRequired).toEqual(["billing@2", "projects@1"]);
  });

  it("2. an optional capability is missing: loaded, and the product is told which", () => {
    const result = negotiate(
      manifest({ capabilities: ["session@1"], optionalCapabilities: ["models@1"] }),
      host("session@1"),
    );
    expect(result.load).toBe(true);
    expect(result.outcome).toBe("load");
    expect(result.missingOptional).toEqual(["models@1"]);
    expect(result.missingRequired).toEqual([]);
  });

  it("3. the host offers capabilities the product did not declare: ignored", () => {
    const result = negotiate(
      manifest({ capabilities: ["session@1"] }),
      host("session@1", "billing@1", "session@2"),
    );
    expect(result.load).toBe(true);
    expect(result.ignoredHostCapabilities).toEqual(["billing@1", "session@2"]);
    expect(result.missingOptional).toEqual([]);
  });

  it("4. the manifest has fields or entry points the host does not know: ignored, rest loads", () => {
    const result = negotiate(
      manifest(
        {
          capabilities: ["session@1"],
          app: { ...app("1"), panels: [{ id: "motion" }] },
          superAgentModes: [{ id: "motion", composer: { expose: "./Composer", version: "1" } }],
        },
        { author: { name: "OpenDesign" }, license: "Apache-2.0", title: "Motion Studio" },
      ),
      host("session@1"),
    );
    expect(result.load).toBe(true);
    expect(result.outcome).toBe("load");
    expect(result.ignoredFields).toEqual([
      "author",
      "license",
      "od.superAgentModes",
      "od.app.panels",
    ]);
    expect(result.unsupportedMountVersion).toBeUndefined();
  });

  it("4. except the mount entry: a version the host does not know means not loaded", () => {
    expect(MOUNT_ENTRY_VERSIONS).toEqual(["1"]);
    const result = negotiate(
      manifest({ capabilities: ["session@1"], app: app("2") }),
      host("session@1"),
    );
    expect(result.load).toBe(false);
    expect(result.outcome).toBe("unsupported-mount-version");
    expect(result.unsupportedMountVersion).toBe("2");
    // A product without an app has nothing to mount and nothing to refuse.
    expect(negotiate(manifest({ capabilities: [] }), host()).load).toBe(true);
  });

  it("5. the manifest specVersion is above the host's: the whole manifest is refused", () => {
    const result = negotiate(
      { ...manifest({ capabilities: [] }), specVersion: "2" },
      host("session@1"),
    );
    expect(result.load).toBe(false);
    expect(result.outcome).toBe("unsupported-spec-version");
    expect(negotiate(manifest({ capabilities: [] }), { ...host(), specVersion: "2" }).load).toBe(
      true,
    );
  });

  it("6. an unknown capability or method is invoked: UNSUPPORTED, never an exception", async () => {
    const { bridge } = createHostBridge({
      info: { hostKind: "test", shellVersion: "0", specVersion: "1", product: "motion" },
      providers: [{ id: "session@1", methods: { getAccount: () => ({ ok: true, data: null }) } }],
    });
    await expect(bridge.invoke("billing@1", "getSummary")).resolves.toMatchObject({
      ok: false,
      error: { code: "UNSUPPORTED" },
    });
    await expect(bridge.invoke("session@1", "deleteAccount")).resolves.toMatchObject({
      ok: false,
      error: { code: "UNSUPPORTED" },
    });
  });
});

describe("negotiate: details", () => {
  it("treats capabilities offered as unavailable as missing", () => {
    const result = negotiate(manifest({ capabilities: ["session@1"] }), {
      specVersion: "1",
      capabilities: [{ name: "session", version: "1.0.0", status: "unavailable" }],
    });
    expect(result.missingRequired).toEqual(["session@1"]);
  });

  it("loads with degraded capabilities and reports them", () => {
    const result = negotiate(manifest({ capabilities: ["session@1"] }), {
      specVersion: "1",
      capabilities: [{ name: "session", version: "1.4.0", status: "degraded" }],
    });
    expect(result.load).toBe(true);
    expect(result.degraded).toEqual(["session@1"]);
  });

  it("refuses an invalid manifest and lists the problems", () => {
    const result = negotiate({ specVersion: "1", name: "Motion", od: {} }, host("session@1"));
    expect(result.load).toBe(false);
    expect(result.outcome).toBe("invalid-manifest");
    expect(result.missingRequired).toEqual([]);
    expect(result.missingOptional).toEqual([]);
    expect(result.degraded).toEqual([]);
    expect(result.ignoredHostCapabilities).toEqual([]);
    expect(result.problems.map((problem) => problem.path)).toEqual([
      "name",
      "version",
      "od.kind",
      "od.capabilities",
    ]);
  });

  it("refuses when the host's specVersion is malformed", () => {
    expect(negotiate(manifest({ capabilities: [] }), { ...host(), specVersion: "v1" }).load).toBe(
      false,
    );
  });

  it("counts a capability listed as both required and optional as required", () => {
    const result = negotiate(
      manifest({ capabilities: ["models@1"], optionalCapabilities: ["models@1"] }),
      host(),
    );
    expect(result.missingRequired).toEqual(["models@1"]);
    expect(result.missingOptional).toEqual([]);
  });
});
