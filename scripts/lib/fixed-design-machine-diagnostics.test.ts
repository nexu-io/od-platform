import { describe, expect, it } from "vitest";
import {
  AcceptanceDiagnostics,
  diagnosticPath,
} from "../../e2e/fixed-design-machine-diagnostics.ts";
import { productApiPrefix } from "../../packages/contracts/src/product-binding.ts";
import { DESIGN_MACHINE_ORIGIN, designMachineApiPath } from "../../registry/design-test-machine.ts";

const projects = designMachineApiPath("projects");
const designApi = designMachineApiPath("");
const at = (path: string, method = "GET") => diagnosticPath(DESIGN_MACHINE_ORIGIN + path, method);

describe("fixed Test acceptance diagnostic output", () => {
  it("retains only safe scoped paths, not query, fragment, project identifiers or preview capability", () => {
    expect(at("/design?secret=synthetic-hidden#hidden")).toBe("/design");
    expect(at("/__od/releases/design/" + "a".repeat(64) + "/App.js?secret=hidden")).toBe(
      "/__od/releases/design/" + "a".repeat(64) + "/App.js",
    );
    expect(at("/assets/index-abcdefgh.js")).toBe("/assets/index-abcdefgh.js");
    expect(at(projects + "/synthetic-project/preview/synthetic-capability/index.html")).toBe(
      projects + "/<project>/preview/<scope>/<file>",
    );
    expect(
      at(
        "/design/projects/synthetic-project/conversations/synthetic-conversation/files/index.html",
      ),
    ).toBe("/design/projects/<project>/conversations/<conversation>/<file>");
    expect(at(projects + "/synthetic-project/preview-url?file=index.html")).toBe(
      projects + "/<project>/preview-url",
    );
    expect(at(projects + "/synthetic-project/raw/private-name.html")).toBe(
      projects + "/<project>/raw/<file>",
    );
    expect(at(projects + "/synthetic-project", "DELETE")).toBe(projects + "/<project>");
    expect(at(designApi + "unapproved/synthetic-secret")).toBe(
      productApiPrefix("design") + "/<blocked>",
    );
    expect(at("/unapproved/synthetic-secret")).toBe("/<blocked>");
    expect(
      diagnosticPath("https://user:synthetic-secret@apps-test.powerformer.net/design", "GET"),
    ).toBe("<other-origin>");
    expect(diagnosticPath("https://other.invalid/synthetic-secret", "GET")).toBe("<other-origin>");
    expect(diagnosticPath("not a URL", "GET")).toBe("<invalid-url>");
  });
  it("bounds the records and classifies console failures without retaining the message", () => {
    const diagnostics = new AcceptanceDiagnostics();
    for (let i = 0; i < 100; i++)
      diagnostics.record("GET", DESIGN_MACHINE_ORIGIN + "/design?secret=synthetic-hidden", 200);
    diagnostics.record(
      "GET",
      DESIGN_MACHINE_ORIGIN + "/unapproved/synthetic-hidden",
      "scope-blocked",
    );
    diagnostics.consoleError("Content Security Policy synthetic-hidden");
    diagnostics.consoleError("Import map synthetic-hidden");
    diagnostics.consoleError("Failed to fetch dynamically imported module synthetic-hidden");
    diagnostics.consoleError("net::ERR_FAILED synthetic-hidden");
    diagnostics.consoleError("Unexpected synthetic-hidden");
    expect(diagnostics.total).toBe(101);
    expect(diagnostics.first).toHaveLength(32);
    expect(diagnostics.last).toHaveLength(48);
    expect(diagnostics.last.at(-1)).toEqual({
      method: "GET",
      path: "/<blocked>",
      result: "scope-blocked",
    });
    expect(diagnostics.consoleErrors).toEqual({
      csp: 1,
      importmap: 1,
      module: 1,
      network: 1,
      other: 1,
    });
    expect(JSON.stringify(diagnostics)).not.toContain("synthetic-hidden");
  });
});
