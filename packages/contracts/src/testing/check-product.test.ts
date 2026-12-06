// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import type { MountContext, ProductMount } from "../mount.ts";
import {
  assertContract,
  checkProduct,
  formatReport,
  type CheckId,
  type ContractReport,
} from "./check-product.ts";
import { HOST_OWNED_ATTRIBUTE } from "./global-effects.ts";

const manifest = {
  specVersion: "1",
  name: "motion",
  version: "0.1.0",
  od: {
    kind: "product",
    capabilities: ["storage@1", "chrome@1", "i18n@1"],
    optionalCapabilities: ["models@1"],
  },
};

/** A well-behaved product: renders into its root, scopes its styles, cleans up everything. */
const goodMount: ProductMount = (el, ctx) => {
  const paragraph = document.createElement("p");
  paragraph.textContent = `hello (${ctx.locale})`;
  el.append(paragraph);
  const style = document.createElement("style");
  style.textContent = `[data-od-product="motion"] p { margin: 0 } .motion-button { color: red }
    @media (min-width: 600px) { .motion-grid { display: grid } }`;
  document.head.append(style);
  const off = ctx.bridge.subscribe("i18n@1", "localeChanged", () => {});
  void ctx.bridge.invoke("storage@1", "set", { key: "visited", value: "1" });
  void ctx.bridge.invoke("chrome@1", "setTitle", { title: "Motion" });
  return {
    unmount() {
      el.replaceChildren();
      style.remove();
      off();
    },
  };
};

/** Wraps the good product with one misbehaviour. */
function misbehaving(during: (el: HTMLElement, ctx: MountContext) => void): ProductMount {
  return async (el, ctx) => {
    const handle = await goodMount(el, ctx);
    during(el, ctx);
    return handle;
  };
}

function failed(report: ContractReport): CheckId[] {
  return report.checks
    .filter((check) => check.status === "fail" && check.severity === "error")
    .map((check) => check.id);
}

function details(report: ContractReport, id: CheckId): string[] {
  return report.checks.filter((check) => check.id === id).flatMap((check) => check.details);
}

afterEach(() => {
  document.head.replaceChildren();
  document.body.replaceChildren();
});

describe("checkProduct: a well-behaved product", () => {
  it("passes every check", async () => {
    const report = await checkProduct({ manifest, mount: goodMount });
    assertContract(report);
    expect(report.checks.every((check) => check.status === "pass")).toBe(true);
    expect(report.product).toBe("motion");
    expect(report.calls.map((call) => call.kind)).toEqual([
      "subscribe",
      "invoke",
      "invoke",
      "subscribe",
      "invoke",
      "invoke",
    ]);
  });

  it("accepts a loader and an exercise step", async () => {
    const report = await checkProduct({
      manifest,
      load: async () => ({ mount: goodMount }),
      exercise: async ({ host, element }) => {
        expect(element.textContent).toContain("hello");
        await host.bridge.invoke("models@1", "listModels");
      },
    });
    assertContract(report);
    expect(report.checks.find((check) => check.id === "mount.exercise")).toMatchObject({
      status: "pass",
    });
  });
});

describe("checkProduct: binding the fake shell from the manifest", () => {
  it("migrates seeded legacy storage according to the manifest", async () => {
    const local = new Map([["old-drafts", "saved"]]);
    const report = await checkProduct({
      manifest: {
        ...manifest,
        od: {
          ...manifest.od,
          storage: { schemaVersion: 2, legacyKeys: [{ key: "drafts", legacy: "old-drafts" }] },
        },
      },
      host: { state: { storage: { local, session: new Map() } } },
      mount: goodMount,
      exercise: async ({ context }) => {
        await expect(context.bridge.invoke("storage@1", "get", { key: "drafts" })).resolves.toEqual(
          {
            ok: true,
            data: { value: "saved" },
          },
        );
      },
    });
    assertContract(report);
    expect(local.get("od.motion.v2.drafts")).toBe("saved");
    expect(local.get("old-drafts")).toBe("saved");
  });

  it("writes storage with the manifest's schema version", async () => {
    const keys: string[] = [];
    const report = await checkProduct({
      manifest: { ...manifest, od: { ...manifest.od, storage: { schemaVersion: 3 } } },
      mount: goodMount,
      exercise: ({ host }) => {
        keys.push(...host.state.storage.local.keys());
      },
    });
    assertContract(report);
    expect(keys).toEqual(["od.motion.v3.visited"]);
  });

  it("adds the manifest's analytics product to every tracked event", async () => {
    const tracked: unknown[] = [];
    const report = await checkProduct({
      manifest: {
        ...manifest,
        od: {
          ...manifest.od,
          capabilities: [...manifest.od.capabilities, "tracking@1"],
          tracking: { product: "motion-web" },
        },
      },
      mount: goodMount,
      exercise: async ({ context, host }) => {
        await context.bridge.invoke("tracking@1", "track", { event: "opened" });
        tracked.push(...host.state.tracked);
      },
    });
    assertContract(report);
    expect(tracked).toEqual([{ event: "opened", product: "motion-web" }]);
  });
});

describe("checkProduct: global side effects", () => {
  it("catches a global preflight stylesheet", async () => {
    const report = await checkProduct({
      manifest,
      mount: misbehaving(() => {
        const style = document.createElement("style");
        style.textContent = `/* preflight */ *, ::before, ::after { box-sizing: border-box; margin: 0 }
          @layer base { h1 { font-size: inherit } }`;
        document.head.append(style);
      }),
    });
    expect(failed(report)).toEqual(["globals.styles"]);
    expect(details(report, "globals.styles")).toEqual(
      expect.arrayContaining([
        "global selector: *",
        "global selector: ::before",
        "global selector: h1",
      ]),
    );
  });

  it("catches body margin set by a stylesheet", async () => {
    const report = await checkProduct({
      manifest,
      mount: misbehaving(() => {
        const style = document.createElement("style");
        style.textContent = "body { margin: 0 }";
        document.head.append(style);
      }),
    });
    expect(failed(report)).toEqual(["globals.styles"]);
    expect(details(report, "globals.styles")).toContain("global selector: body");
    // The computed-style probe sees the effect too, not only the selector scan. (happy-dom has
    // no user-agent margin, so the value before is empty there; browsers report 8px.)
    expect(details(report, "globals.styles")).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^computed body margin-top while mounted: ".*" → "0px"$/),
      ]),
    );
  });

  it("catches body margin through computed styles when the stylesheet is not scanned", async () => {
    const report = await checkProduct({
      manifest,
      mount: misbehaving(() => {
        const style = document.createElement("style");
        style.setAttribute(HOST_OWNED_ATTRIBUTE, "");
        style.textContent = "body { margin: 0 }";
        document.head.append(style);
      }),
    });
    expect(failed(report)).toEqual(["globals.styles"]);
    // Stands in for a sheet the scan cannot read, such as a cross-origin <link>.
    const found = details(report, "globals.styles").filter((detail) => detail.includes("mounted"));
    expect(found).toEqual(
      ["top", "right", "bottom", "left"].map((side) =>
        expect.stringMatching(
          new RegExp(`^computed body margin-${side} while mounted: ".*" → "0px"$`),
        ),
      ),
    );
  });

  it("catches styles injected at import time when given a loader", async () => {
    const report = await checkProduct({
      manifest,
      load: () => {
        const style = document.createElement("style");
        style.textContent = ":root { --motion-accent: red }";
        document.head.append(style);
        return { mount: goodMount };
      },
    });
    expect(failed(report)).toEqual(["globals.styles"]);
  });

  it("checks property registrations against the product namespace and inheritance", async () => {
    const report = await checkProduct({
      manifest,
      mount: misbehaving(() => {
        const style = document.createElement("style");
        style.textContent = `
          @property --motion-shadow { syntax: "*"; inherits: false; initial-value: 0 }
          @property --tw-shadow { syntax: "*"; inherits: false; initial-value: 0 }
          @property --od-accent { syntax: "*"; inherits: false; initial-value: red }
          @property --motion-inherited { syntax: "*"; inherits: true; initial-value: red }
        `;
        document.head.append(style);
      }),
    });
    const registrations = details(report, "globals.styles").filter((line) =>
      line.includes("@property"),
    );
    expect(failed(report)).toEqual(["globals.styles"]);
    expect(registrations).toEqual([
      "global selector: @property --tw-shadow",
      "global selector: @property --od-accent",
      "global selector: @property --motion-inherited",
    ]);
  });

  it("samples computed root variables even when their stylesheet is unreadable to the scanner", async () => {
    const report = await checkProduct({
      manifest,
      mount: misbehaving(() => {
        const style = document.createElement("style");
        style.setAttribute(HOST_OWNED_ATTRIBUTE, "");
        style.textContent = ":root { --motion-accent: red }";
        document.head.append(style);
      }),
    });
    expect(failed(report)).toEqual(["globals.styles"]);
    expect(details(report, "globals.styles")).toContain(
      'computed html --motion-accent while mounted: "" → "red"',
    );
  });

  it("ignores stylesheets the host owns", async () => {
    const hostStyle = document.createElement("style");
    hostStyle.setAttribute(HOST_OWNED_ATTRIBUTE, "");
    hostStyle.textContent = "body { margin: 8px }";
    document.head.append(hostStyle);
    const report = await checkProduct({ manifest, mount: goodMount });
    expect(details(report, "globals.styles")).toEqual([]);
    assertContract(report);
  });

  it("warns when browser security prevents reading CSS rules", async () => {
    const href = "https://styles.example/theme.css";
    const report = await checkProduct({
      manifest,
      mount: misbehaving(() => {
        const link = document.createElement("link");
        link.rel = "alternate stylesheet";
        link.href = href;
        Object.defineProperty(link, "sheet", {
          value: {
            get cssRules() {
              throw new DOMException("CSS rules are inaccessible", "SecurityError");
            },
          },
        });
        document.head.append(link);
      }),
    });
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "globals.styles",
        status: "fail",
        severity: "warning",
        details: [href],
      }),
    );
  });

  it("catches inline styles and classes on <body> and <html>, and restores them", async () => {
    const report = await checkProduct({
      manifest,
      mount: misbehaving(() => {
        document.body.style.margin = "0";
        document.documentElement.classList.add("dark");
      }),
    });
    expect(failed(report)).toEqual(["globals.styles"]);
    expect(details(report, "globals.styles").join("\n")).toMatch(/<body style>[\s\S]*<html class>/);
    expect(document.body.getAttribute("style")).toBeNull();
    expect(document.documentElement.getAttribute("class")).toBeNull();
  });

  it("catches document.title writes, and restores the title", async () => {
    document.title = "Shell";
    const report = await checkProduct({
      manifest,
      mount: misbehaving(() => {
        document.title = "OpenDesign Motion";
      }),
    });
    expect(failed(report)).toEqual(["globals.title"]);
    expect(details(report, "globals.title")[0]).toContain('"Shell" → "OpenDesign Motion"');
    expect(document.title).toBe("Shell");
  });

  it("catches a title written and restored before the check looks", async () => {
    document.title = "Shell";
    const report = await checkProduct({
      manifest,
      mount: misbehaving(() => {
        document.title = "Motion";
        document.title = "Shell";
      }),
    });
    expect(failed(report)).toEqual(["globals.title"]);
  });

  it("catches <html lang> and dir writes, and restores them", async () => {
    document.documentElement.lang = "en";
    const report = await checkProduct({
      manifest,
      mount: misbehaving(() => {
        document.documentElement.lang = "zh-CN";
        document.documentElement.dir = "ltr";
      }),
    });
    expect(failed(report)).toEqual(["globals.lang"]);
    expect(details(report, "globals.lang")).toEqual([
      '<html lang> while mounted: "en" → "zh-CN"',
      '<html dir> while mounted: (none) → "ltr"',
      '<html lang> after unmount: "en" → "zh-CN"',
      '<html dir> after unmount: (none) → "ltr"',
    ]);
    expect(document.documentElement.lang).toBe("en");
  });
});

describe("checkProduct: mount and unmount", () => {
  it("catches nodes left in <body> after unmount", async () => {
    const report = await checkProduct({
      manifest,
      mount: misbehaving(() => {
        const portal = document.createElement("div");
        portal.id = "motion-toast";
        document.body.append(portal);
      }),
    });
    expect(failed(report)).toEqual(["unmount.no-leftover-nodes"]);
    expect(details(report, "unmount.no-leftover-nodes")).toEqual(["<div#motion-toast>"]);
  });

  it("warns about nodes left in <head> without failing", async () => {
    const report = await checkProduct({
      manifest,
      mount: misbehaving(() => {
        const style = document.createElement("style");
        style.className = "motion-css";
        style.textContent = ".motion-x { color: red }";
        document.head.append(style);
      }),
    });
    expect(report.ok).toBe(true);
    expect(details(report, "unmount.no-leftover-nodes")).toEqual(["<style.motion-css>"]);
  });

  it("catches a root that is not emptied and subscriptions that are not released", async () => {
    const report = await checkProduct({
      manifest,
      mount: (el, ctx) => {
        el.textContent = "sticky";
        ctx.bridge.subscribe("i18n@1", "localeChanged", () => {});
        return { unmount() {} };
      },
    });
    expect(failed(report)).toEqual(["unmount.empties-root", "unmount.releases-subscriptions"]);
  });

  it("catches a mount that throws, returns no handle, or renders nothing", async () => {
    const throws = await checkProduct({
      manifest,
      mount: () => {
        throw new Error("boom");
      },
    });
    expect(failed(throws)).toEqual(["mount.handle"]);
    expect(throws.checks.find((check) => check.id === "mount.handle")?.message).toContain("boom");

    const noHandle = await checkProduct({
      manifest,
      mount: () => undefined as unknown as { unmount(): void },
    });
    expect(failed(noHandle)).toEqual(["mount.handle"]);

    const empty = await checkProduct({ manifest, mount: () => ({ unmount() {} }) });
    expect(failed(empty)).toEqual(["mount.renders"]);
  });

  it("times out a mount that never settles", async () => {
    const report = await checkProduct({
      manifest,
      mount: () => new Promise(() => {}),
      timeoutMs: 20,
    });
    expect(failed(report)).toEqual(["mount.handle"]);
  });

  it("reports an exercise step that throws", async () => {
    const report = await checkProduct({
      manifest,
      mount: goodMount,
      exercise: () => {
        throw new Error("button not found");
      },
    });
    expect(failed(report)).toEqual(["mount.exercise"]);
  });

  it("sends leaveRequested before unmount, as the shell does", async () => {
    let leaveReason: unknown;
    const report = await checkProduct({
      manifest,
      mount: (el, ctx) => {
        el.textContent = "editor";
        const off = ctx.bridge.subscribe("chrome@1", "leaveRequested", (payload) => {
          leaveReason = payload;
        });
        return {
          unmount() {
            off();
            el.replaceChildren();
          },
        };
      },
    });
    assertContract(report);
    expect(leaveReason).toEqual({ reason: "unmount" });
  });
});

describe("checkProduct: capabilities and manifest", () => {
  it("catches capabilities used but not declared", async () => {
    const report = await checkProduct({
      manifest,
      mount: misbehaving((_el, ctx) => {
        void ctx.bridge.invoke("billing@1", "openUpgrade", { mode: "upgrade", hookId: "x" });
        ctx.bridge.subscribe("session@1", "accountChanged", () => {})();
        void ctx.bridge.invoke("made-up@1", "anything");
      }),
    });
    expect(failed(report)).toEqual(["capabilities.declared"]);
    expect(details(report, "capabilities.declared").toSorted()).toEqual([
      "billing@1 (openUpgrade)",
      "made-up@1 (anything)",
      "session@1 (on accountChanged)",
    ]);
  });

  it("fails an invalid manifest and skips the mount", async () => {
    let mounted = false;
    const report = await checkProduct({
      manifest: { ...manifest, name: "Motion" },
      mount: () => {
        mounted = true;
        return { unmount() {} };
      },
    });
    expect(failed(report)).toEqual(["manifest.valid"]);
    expect(mounted).toBe(false);
    expect(formatReport(report)).toContain("name: must match");
  });

  it("fails when the fake shell would not load the product", async () => {
    const report = await checkProduct({
      manifest: { ...manifest, od: { kind: "product", capabilities: ["atom.exec@1"] } },
      mount: goodMount,
    });
    expect(failed(report)).toEqual(["manifest.negotiation"]);
    expect(report.negotiation?.missingRequired).toEqual(["atom.exec@1"]);
  });

  it("does not mount a product whose mount entry version the shell does not know", async () => {
    let mounted = false;
    const report = await checkProduct({
      manifest: {
        ...manifest,
        od: { ...manifest.od, app: { mount: { expose: "./App", version: "2" } } },
      },
      mount: () => {
        mounted = true;
        return { unmount() {} };
      },
    });
    expect(failed(report)).toEqual(["manifest.negotiation"]);
    expect(mounted).toBe(false);
    expect(report.negotiation).toMatchObject({
      outcome: "unsupported-mount-version",
      unsupportedMountVersion: "2",
    });
    expect(details(report, "manifest.negotiation")).toEqual([
      "mount entry version 2 is not supported",
    ]);
  });

  it("mounts the product on its one base path, /<name>", async () => {
    const basePaths: string[] = [];
    const report = await checkProduct({
      manifest: {
        ...manifest,
        od: { ...manifest.od, app: { mount: { expose: "./App", version: "1" } } },
      },
      mount: (el, ctx) => {
        basePaths.push(ctx.basePath);
        return goodMount(el, ctx);
      },
    });
    assertContract(report);
    expect(basePaths).toEqual(["/motion", "/motion"]);
  });

  it("mounts as the web app by default and lets a test choose the mode and features", async () => {
    const envs: MountContext["env"][] = [];
    const mount: ProductMount = (el, ctx) => {
      envs.push(ctx.env);
      return goodMount(el, ctx);
    };
    assertContract(await checkProduct({ manifest, mount }));
    const env = { mode: "desktop", features: { diskless: true } } as const;
    assertContract(await checkProduct({ manifest, mount, host: { env } }));
    expect(envs).toEqual([{ mode: "web", features: {} }, { mode: "web", features: {} }, env, env]);
  });

  it("lets a test simulate a shell without an optional capability", async () => {
    const report = await checkProduct({
      manifest,
      mount: goodMount,
      host: { capabilities: ["storage@1", "chrome@1", "i18n@1"] },
    });
    assertContract(report);
    expect(report.negotiation?.missingOptional).toEqual(["models@1"]);
  });

  it("fails without a DOM", async () => {
    const report = await checkProduct({
      manifest,
      mount: goodMount,
      document: {} as Document,
    });
    expect(failed(report)).toEqual(["environment"]);
  });
});
